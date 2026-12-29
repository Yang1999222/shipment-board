/**
 * v3.15 「没拉过的日子」：每个邮箱哪段时间完整读过，最近 90 天里哪几天没有。
 *
 * 只记完整读过的：只拉未读的、中途停的、没读完的都不记。宁可说「不确定」，不说「拉过」。
 */
import { and, asc, desc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import type { DayRange, MailCoverage } from "../../../shared/contracts/mailInbox.ts";
import { mailSourceOf } from "../../../shared/domain/mailSources.ts";
import { addDays, checkWindow, shDay, shMs, type MailWindow } from "../../../src/domain/mailWindow.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, mailCoverage as coverageRows, sourceRecords, syncRuns } from "../../db/schema.ts";
import { mailAccounts } from "../appSettings.ts";
import { mailAccountLabels, mailBoxId, maskMailUser } from "./config.ts";
import type { MailboxOutcome } from "./imapSync.ts";

const DAYS = 90;
const DAY = 86_400_000;
/** 两段之间差这么多以内算接着的：按日期拉的只写到分钟 */
const JOIN = 60_000;

type Span = { from: number; to: number };

/** 重叠、相接的合成一段，按先后排好。 */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from - last.to <= JOIN) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

export type CoverageNote = {
  /** 见 config.ts 的 mailBoxId */
  mailboxId: string;
  /** window = 按日期、按天数拉的；chain = 「自上次拉取以来」 */
  kind: "window" | "chain";
  /** chain 只在还没有链、或 restart 时用它 */
  from: Date;
  to: Date;
  /** 前面断了，从 from 另起一段：邮箱重建过，或「读到哪」跳过了没读的信。原来那段留着，那时确实读过。 */
  restart?: boolean;
};

/**
 * 记一段完整读过的。先读后写放在一个事务里，同时来的两次排着做，不会互相盖掉。
 * chain：「自上次拉取以来」接着上次读到的往后读，所以把最近那一段的 to 往后移；
 * 中间没读完的那几次不用记，下次读完时一起补上。
 */
export async function noteCoverage(db: AppDb, note: CoverageNote): Promise<void> {
  const { mailboxId, kind, from, to } = note;
  if (!(from <= to)) return;
  await db.transaction(async (tx) => {
    const mine = and(eq(coverageRows.mailboxId, mailboxId), eq(coverageRows.kind, kind));
    const readAt = new Date();
    if (kind === "chain") {
      const [last] = note.restart ? [] : await tx.select().from(coverageRows).where(mine).orderBy(desc(coverageRows.fromAt), desc(coverageRows.toAt)).limit(1);
      if (!last) await tx.insert(coverageRows).values({ mailboxId, kind, fromAt: from, toAt: to, readAt });
      else if (last.toAt < to) await tx.update(coverageRows).set({ toAt: to, readAt }).where(eq(coverageRows.id, last.id));
      return;
    }
    const near = await tx
      .select()
      .from(coverageRows)
      .where(and(mine, gte(coverageRows.toAt, new Date(from.getTime() - JOIN)), lte(coverageRows.fromAt, new Date(to.getTime() + JOIN))));
    if (near.length) await tx.delete(coverageRows).where(inArray(coverageRows.id, near.map((r) => r.id)));
    await tx.insert(coverageRows).values({
      mailboxId,
      kind,
      fromAt: new Date(Math.min(from.getTime(), ...near.map((r) => r.fromAt.getTime()))),
      toAt: new Date(Math.max(to.getTime(), ...near.map((r) => r.toAt.getTime()))),
      readAt,
    });
  });
}

/** 连着的日子合成一段；days 从早到晚。 */
function dayRanges(days: string[]): DayRange[] {
  const out: DayRange[] = [];
  for (const day of days) {
    const last = out.at(-1);
    if (last && addDays(last.to, 1) === day) {
      last.to = day;
      last.days += 1;
    } else out.push({ from: day, to: day, days: 1 });
  }
  return out;
}

/** 最近 90 天（不含今天，北京日期），每个启用的邮箱哪几天没拉过、哪几天说不准。 */
export async function mailCoverage(db: AppDb, now: Date = new Date()): Promise<MailCoverage> {
  const accounts = mailAccounts();
  const labels = mailAccountLabels(accounts);
  const known = new Set(accounts.map(mailBoxId));
  const on = accounts.filter((a) => a.enabled);
  if (!on.length) return { ok: true, mailboxes: [] };

  const today = shDay(now.getTime());
  const days = Array.from({ length: DAYS }, (_, i) => addDays(today, i - DAYS));
  const since = new Date(shMs(days[0]!)!);
  const until = new Date(shMs(today)!);

  const rows = await db
    .select()
    .from(coverageRows)
    .where(and(inArray(coverageRows.mailboxId, on.map(mailBoxId)), gte(coverageRows.toAt, since)));
  const mails = await db
    .selectDistinct({
      mailboxId: sourceRecords.mailboxId,
      source: sourceRecords.source,
      day: sql<string>`to_char(${sourceRecords.receivedAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`,
    })
    .from(sourceRecords)
    .where(and(gte(sourceRecords.receivedAt, since), lt(sourceRecords.receivedAt, until)));

  // 旧信没写邮箱，删掉重加过的邮箱编号也换了：只知道是哪一家。这一家接了几个，就每个都算说不准
  const byId = new Set<string>();
  const bySource = new Set<string>();
  for (const m of mails) {
    if (m.mailboxId && known.has(m.mailboxId)) byId.add(`${m.mailboxId} ${m.day}`);
    else bySource.add(`${m.source} ${m.day}`);
  }

  // 很早的拉取没记读全没有：从这一家最早的一封信，到最后一次那样的拉取，没拉到信的日子也说不准
  const [vague] = await db.select({ day: sql<string | null>`to_char(max(${auditLogs.createdAt}) at time zone 'Asia/Shanghai', 'YYYY-MM-DD')` }).from(auditLogs).where(and(eq(auditLogs.action, "mail.sync"), sql`${auditLogs.diff}->'mailboxes' IS NULL`));
  const firsts = vague?.day ? await db.select({ source: sourceRecords.source, day: sql<string>`to_char(min(${sourceRecords.receivedAt}) at time zone 'Asia/Shanghai', 'YYYY-MM-DD')` }).from(sourceRecords).groupBy(sourceRecords.source) : [];
  const firstOf = new Map(firsts.map((f) => [f.source, f.day]));

  return {
    ok: true,
    mailboxes: on.map((a) => {
      const box = mailBoxId(a);
      const read = merge(rows.filter((r) => r.mailboxId === box).map((r) => ({ from: r.fromAt.getTime(), to: r.toAt.getTime() })));
      const source = mailSourceOf(a.provider);
      const left = days.filter((day) => {
        const start = shMs(day)!;
        return !read.some((s) => s.from <= start && s.to >= start + DAY - 1);
      });
      const first = firstOf.get(source);
      const seen = (day: string) => byId.has(`${box} ${day}`) || bySource.has(`${source} ${day}`) || Boolean(first && day >= first && day <= vague!.day!);
      return { id: a.id, label: labels.get(a.id)!, gaps: dayRanges(left.filter((d) => !seen(d))), unsure: dayRanges(left.filter(seen)) };
    }),
  };
}

/** 操作记录 mail.sync 里用得上的几项。以前的版本写得少，哪一项都可能没有。 */
type SyncDiff = {
  range?: string;
  window?: MailWindow;
  unreadOnly?: boolean;
  stopped?: boolean;
  backlog?: number;
  /** 只说最后读的那个邮箱 */
  fetchMode?: string;
  mailboxes?: Partial<MailboxOutcome>[];
};

/**
 * 升级时补以前的：表是空的才从操作记录里算一遍，算出来的一次写进去。返回补了几段。
 * 要在第一次 noteCoverage 之前叫；重复叫不会再算。
 */
export async function seedCoverage(db: AppDb): Promise<number> {
  return db.transaction(async (tx) => {
    if ((await tx.select({ id: coverageRows.id }).from(coverageRows).limit(1)).length) return 0;
    const logs = await tx
      .select({ diff: auditLogs.diff, at: auditLogs.createdAt, startedAt: syncRuns.startedAt })
      .from(auditLogs)
      .leftJoin(syncRuns, eq(syncRuns.id, auditLogs.objectId))
      .where(eq(auditLogs.action, "mail.sync"))
      .orderBy(asc(auditLogs.createdAt));

    const accounts = new Map(mailAccounts().map((a) => [a.id, { address: maskMailUser(a.user), box: mailBoxId(a) }]));
    const windows = new Map<string, Span[]>();
    const chains = new Map<string, Span[]>();
    const push = (to: Map<string, Span[]>, id: string, s: Span) => to.set(id, [...(to.get(id) ?? []), s]);

    for (const log of logs) {
      const d = (log.diff ?? {}) as SyncDiff;
      if (!Array.isArray(d.mailboxes)) continue;
      const lastRead = d.mailboxes.filter((o) => !o.paused && !o.skipped).at(-1);
      for (const o of d.mailboxes) {
        if (!o.id || o.ok !== true || o.paused || o.skipped) continue;
        // 同一个邮箱后来改成了别的地址：以前读的不是现在这个
        const now = accounts.get(o.id);
        if (!now?.address || now.address !== o.label?.replace(/（\d+）$/, "")) continue;
        const id = now.box;

        const start = log.startedAt?.getTime();
        // 停在哪个邮箱没写，只可能是最后读的那个；还剩几封是几个邮箱加在一起的，有剩就都不算
        const whole = start !== undefined && d.unreadOnly === false && d.backlog === 0 && (d.stopped === false || (d.stopped === true && o !== lastRead));

        if (d.range === "since_last") {
          const chain = chains.get(id)?.at(-1);
          // 重建过：只读了最近几十封，和上次之间可能有没读的
          const rebuilt = o === lastRead && d.fetchMode !== "incremental";
          // 只拉未读也会把「读到哪」往前推，跳过的已读信以后不会再读
          const jumped = d.unreadOnly !== false && o.fetched !== 0;
          if (whole && chain && !rebuilt) chain.to = Math.max(chain.to, start);
          else if (whole) push(chains, id, { from: start, to: start });
          else if (chain && (rebuilt || jumped)) push(chains, id, { from: log.at.getTime(), to: log.at.getTime() });
        } else if (whole && (d.range === "7d" || d.range === "30d")) {
          push(windows, id, { from: start - (d.range === "7d" ? 7 : 30) * DAY, to: start });
        } else if (whole && d.range === "window") {
          const w = checkWindow(d.window, start);
          if (w.ok) push(windows, id, { from: w.fromMs, to: w.toMs });
        }
      }
    }

    const found = [
      ...[...windows].flatMap(([mailboxId, spans]) => merge(spans).map((s) => ({ mailboxId, kind: "window", ...s }))),
      // 只读过一次的 from = to，也留着：下次「自上次拉取以来」从它接着延长
      ...[...chains].flatMap(([mailboxId, spans]) => spans.map((s) => ({ mailboxId, kind: "chain", ...s }))),
    ];
    if (found.length) await tx.insert(coverageRows).values(found.map(({ from, to, ...r }) => ({ ...r, fromAt: new Date(from), toAt: new Date(to) })));
    return found.length;
  });
}
