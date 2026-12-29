/**
 * v3.15 「收到的邮件」：拉进来的每一封信，认没认出来、归到哪一单、人做了什么标记。
 * 状态不另存，每次从来信记录、核实队列和标记现算：信后来归上了、在队列里处理了，这里跟着变。
 */
import { and, inArray, sql, type SQL } from "drizzle-orm";
import type { MailInbox, MailInboxQuery, MailMark, MailRow, MailState } from "../../../shared/contracts/mailInbox.ts";
import { MAIL_MARKS, MAIL_STATES } from "../../../shared/domain/mailInbox.ts";
import { mailProvider, mailSourceOf } from "../../../shared/domain/mailSources.ts";
import { MAIL_PROVIDERS } from "../../../shared/mailProviders.ts";
import { REVIEW_REASON_LABEL } from "../../../src/lib/reviewApi.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItems, orders, sourceRecords } from "../../db/schema.ts";
import { shownNote } from "../../../shared/domain/orderNote.ts";
import { mailBoxLabels } from "../mailIngest/config.ts";
import { NO_KEYS } from "../mailIngest/deadEnd.ts";
import { refsOf } from "../mailIngest/mailRefs.ts";
import { oneAddress, SENDER_USELESS } from "../mailIngest/senderRules.ts";
import { isUuid } from "../trash.ts";

export const rowsOf = async <T>(db: AppDb, query: SQL): Promise<T[]> => ((await db.execute(query)) as unknown as { rows: T[] }).rows;

/** 看板当成跟买货无关、信里却写着亚马逊订单号的：多半是漏认，不能混在广告里。存下的信不会变，看过的记住。 */
const amazonNo = new WeakMap<object, Map<string, boolean>>();
async function amazonMails(db: AppDb): Promise<string[]> {
  let seen = amazonNo.get(db);
  if (!seen) amazonNo.set(db, (seen = new Map()));
  const rows = await rowsOf<{ id: string }>(db, sql`SELECT id FROM source_records WHERE process_status = 'ignored' AND process_result->>'reason' = 'non_actionable_classification' AND coalesce(raw_text, '') <> ''`);
  const fresh = rows.map((r) => r.id).filter((id) => !seen.has(id));
  if (fresh.length) {
    const hits = new Set((await db.select({ id: sourceRecords.id }).from(sourceRecords).where(and(inArray(sourceRecords.id, fresh), sql`(coalesce(${sourceRecords.subject}, '') || ' ' || ${sourceRecords.rawText}) ~ '(^|[^0-9-])[0-9]{3}-[0-9]{7}-[0-9]{7}([^0-9-]|$)'`))).map((r) => r.id));
    for (const id of fresh) seen.set(id, hits.has(id));
  }
  return rows.flatMap((r) => (seen.get(r.id) ? [r.id] : []));
}

/** 每封信现在的样子。s = 来信记录，r = 它在核实队列里的，m = 标记 */
const base = (amazon: string[]) => {
  const v = sql`s.process_result`;
  const reason = sql`${v}->>'reason'`;
  const amz = amazon.length ? sql`s.id IN (${sql.join(amazon.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`;
  return sql`
    r AS (
      SELECT source_record_id AS id,
        (array_agg(id ORDER BY created_at DESC) FILTER (WHERE status = 'open'))[1] AS open_id,
        (array_agg(reason ORDER BY created_at DESC) FILTER (WHERE status = 'open'))[1] AS open_reason,
        (array_agg(resolution ORDER BY resolved_at DESC NULLS LAST) FILTER (WHERE status = 'resolved'))[1] AS answer,
        bool_or(status = 'ignored') AS dropped
      FROM review_items WHERE source_record_id IS NOT NULL GROUP BY source_record_id
    ),
    a AS (
      SELECT s.id, s.source, s.external_id, s.received_at, s.subject, s.sender, s.mailbox_id, s.sync_run_id, s.process_status, s.process_result,
        coalesce(s.raw_text, '') <> '' AS has_text,
        r.open_id, r.open_reason, r.answer, coalesce(r.dropped, false) AS dropped, coalesce(m.note, '') AS note,
        CASE WHEN t.status = 'open' THEN 'todo' WHEN m.mark = 'todo' AND t.status IS NOT NULL THEN 'done' ELSE m.mark END AS mark,
        ${amz} AS amazon,
        CASE
          WHEN r.open_id IS NOT NULL THEN 'review'
          WHEN s.process_status IN ('pending', 'processing', 'failed') THEN 'failed'
          WHEN s.process_status <> 'ignored' AND coalesce(${v}->>'action', '') <> 'review_enqueued' THEN 'known'
          WHEN r.answer IS NOT NULL THEN 'known'
          WHEN m.mark = 'useless' OR r.dropped THEN 'other'
          WHEN ${reason} = 'payment_not_logistics' THEN 'payment'
          WHEN ${reason} = ${NO_KEYS} OR s.process_status <> 'ignored' OR ${amz} THEN 'missed'
          ELSE 'other'
        END AS state
      FROM source_records s
      LEFT JOIN r ON r.id = s.id
      LEFT JOIN mail_marks m ON m.source_record_id = s.id
      LEFT JOIN tasks t ON t.id = m.task_id
    )`;
};

type Raw = {
  id: string; source: string; external_id: string; received_at: string; subject: string | null; sender: string | null; mailbox_id: string | null; sync_run_id: string | null;
  process_status: string; process_result: Record<string, unknown> | null; has_text: boolean; open_id: string | null; open_reason: string | null;
  answer: { action?: string; note?: string | null; targetOrderId?: string | null; sideEffect?: { orderId?: string } | null } | null;
  dropped: boolean; note: string; mark: MailMark | null; amazon: boolean; state: MailState;
};

/** 归到哪几单：处理时认的、核实队列里人归的、拿它补过到货日的 */
export function ordersOf(result: Record<string, unknown> | null, answer?: Raw["answer"]): string[] {
  const v = result ?? {};
  const several = Array.isArray(v.orderIds) ? v.orderIds : [];
  // 人改过归属的，以改的为准
  const all = v.movedAt ? [v.orderId] : [v.orderId, ...several, answer?.sideEffect?.orderId ?? answer?.targetOrderId, v.arrivalOrderId];
  return [...new Set(all.filter((x): x is string => typeof x === "string" && isUuid(x)))];
}

const ANSWERED: Record<string, string> = {
  link_existing: "您核实时归过去的",
  confirm_create: "您核实时新建的单",
  split: "您核实时另外建的单",
  auto_link: "单号后来对上了，自动归过去的",
  handled: "要您办的，您点了「办好了」",
  auto_done: "要您办的，轨迹写着已经办好",
};

function whyOf(r: Raw): string {
  const v = r.process_result ?? {};
  if (r.state === "review") return REVIEW_REASON_LABEL[r.open_reason ?? ""] || "拿不准，等您看";
  if (r.state === "failed") return r.process_status === "failed" ? "看板读这封信时出错了，可以再读一次" : "还没读完，可以再读一次";
  if (r.state === "payment") return "付款通知，只留底，不记账";
  if (r.state === "missed") return r.amazon ? "写着亚马逊订单号，看不出说的是什么事" : v.reason === NO_KEYS ? "信里没有订单号，也没有快递单号" : "没认出来";
  if (r.state === "other") {
    if (r.mark === "useless") return "您标了没用";
    if (v.reason === SENDER_USELESS) return "您说过这个发件人的信没用";
    return r.dropped ? "您在核实队列里收起了" : "看不出跟买货有关";
  }
  if (v.movedAt) return "您改过归属";
  if (v.action === "order_created") return "照这封信建的单";
  if (v.action === "order_updated") return "照这封信更新了这一单";
  if (v.action === "order_known") return "看板里已经有这一单";
  return ANSWERED[r.answer?.action ?? ""] ?? "已经归好";
}

/** 旧信只知道是哪一家的 */
const OLD_BOX = "source:";
function boxName(r: Pick<Raw, "source" | "mailbox_id">, labels: Map<string, string>): string {
  if (r.source === "manual" || r.source === "paste") return "手动粘贴";
  if (r.source === "api") return "接口推送";
  const own = r.mailbox_id && labels.get(r.mailbox_id);
  if (own) return own;
  const p = MAIL_PROVIDERS.find((x) => mailSourceOf(x.id) === r.source);
  return p && p.id !== "custom" ? (mailProvider(p.id)?.name ?? "邮箱") : "邮箱";
}

async function named(db: AppDb, ids: string[]): Promise<Map<string, { name: string; no: string | null }>> {
  if (!ids.length) return new Map();
  const [heads, items] = await Promise.all([
    db.select({ id: orders.id, no: orders.orderNo, notes: orders.notes }).from(orders).where(inArray(orders.id, ids)),
    db.select({ id: orderItems.orderId, name: orderItems.name }).from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(orderItems.id),
  ]);
  const goods = new Map<string, string>();
  for (const i of items) if (!goods.has(i.id)) goods.set(i.id, i.name);
  return new Map(heads.map((o) => [o.id, { name: goods.get(o.id) || shownNote(o.notes) || o.no || "没有名字的单", no: o.no }]));
}

const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
const PAGE = 50;

/** 最近拉进新信的那一次；run 给了编号就看那一次 */
async function runOf(db: AppDb, run: string): Promise<MailInbox["run"]> {
  const which = run === "last" ? sql`true` : isUuid(run) ? sql`s.sync_run_id = ${run}::uuid` : sql`false`;
  const [row] = await rowsOf<{ id: string; at: string; total: number }>(db, sql`
    SELECT s.sync_run_id AS id, coalesce(max(y.started_at), max(s.received_at)) AS at, count(*)::int AS total
    FROM source_records s LEFT JOIN sync_runs y ON y.id = s.sync_run_id
    WHERE s.sync_run_id IS NOT NULL AND ${which} GROUP BY s.sync_run_id ORDER BY 2 DESC LIMIT 1`);
  return row ? { id: row.id, at: new Date(row.at).toISOString(), total: row.total } : null;
}

/** 没指定哪一封时，列表里列哪些 */
function listed(query: MailInboxQuery, scope: SQL[]): SQL[] {
  const pick = [...scope];
  if (query.state) pick.push(sql`a.state = ${query.state}`);
  // 按标记找的时候不管是哪种，标过的都要找得到
  else if (!query.mark) pick.push(sql`a.state <> 'other'`);
  if (query.mark) pick.push(sql`a.mark = ${query.mark}`);
  const [, at, id] = /^(\d{4}-[\dT:.Z-]+)\|([0-9a-f-]{36})$/.exec(query.after ?? "") ?? [];
  if (at && id && isUuid(id) && !Number.isNaN(Date.parse(at))) pick.push(sql`(date_trunc('milliseconds', a.received_at), a.id) < (${at}::timestamptz, ${id}::uuid)`);
  return pick;
}

export async function mailInbox(db: AppDb, query: MailInboxQuery): Promise<MailInbox> {
  const run = query.run ? await runOf(db, query.run) : null;
  const scope: SQL[] = [];
  if (query.run) scope.push(run ? sql`a.sync_run_id = ${run.id}::uuid` : sql`false`);
  if (query.mailbox) scope.push(query.mailbox.startsWith(OLD_BOX) ? sql`(a.source = ${query.mailbox.slice(OLD_BOX.length)} AND a.mailbox_id IS NULL)` : sql`a.mailbox_id = ${query.mailbox}`);
  const q = query.q?.trim().slice(0, 100);
  // 单号多半写在正文里：带几位数字的连正文一起找
  if (q) scope.push(sql`(a.subject ILIKE ${like(q)} OR a.sender ILIKE ${like(q)} OR a.note ILIKE ${like(q)}${/\d{4}/.test(q) ? sql` OR a.id IN (SELECT id FROM source_records WHERE raw_text ILIKE ${like(q)})` : sql``})`);
  const where = (more: SQL[]) => (more.length ? sql`WHERE ${sql.join(more, sql` AND `)}` : sql``);
  const cte = sql`WITH ${base(await amazonMails(db))}`;

  const pick = query.id ? [isUuid(query.id) ? sql`a.id = ${query.id}::uuid` : sql`false`] : listed(query, scope);
  const size = Math.min(Math.max(query.limit || PAGE, 1), 200);

  const [tally, found, boxes] = await Promise.all([
    rowsOf<{ state: MailState; mark: MailMark | null; n: number }>(db, sql`${cte} SELECT a.state, a.mark, count(*)::int AS n FROM a ${where(scope)} GROUP BY 1, 2`),
    rowsOf<Raw>(db, sql`${cte} SELECT a.* FROM a ${where(pick)} ORDER BY date_trunc('milliseconds', a.received_at) DESC, a.id DESC LIMIT ${size + 1}`),
    rowsOf<{ source: string }>(db, sql`SELECT DISTINCT source FROM source_records WHERE mailbox_id IS NULL ORDER BY source`),
  ]);
  const counts = Object.fromEntries(MAIL_STATES.map((s) => [s, 0])) as Record<MailState, number>;
  const marks = Object.fromEntries(MAIL_MARKS.map((m) => [m, 0])) as Record<MailMark, number>;
  for (const t of tally) {
    counts[t.state] += t.n;
    if (t.mark) marks[t.mark] += t.n;
  }
  const labels = mailBoxLabels();
  const page = found.slice(0, size);
  const last = page.at(-1);
  return {
    ok: true,
    mails: await describe(db, page, labels),
    next: found.length > size && last ? `${new Date(last.received_at).toISOString()}|${last.id}` : null,
    counts,
    marks,
    run,
    mailboxes: [
      ...[...labels].map(([boxId, label]) => ({ id: boxId, label })),
      ...boxes.map(({ source }) => ({ id: OLD_BOX + source, label: ["manual", "paste", "api"].includes(source) ? boxName({ source, mailbox_id: null }, labels) : `${boxName({ source, mailbox_id: null }, labels)}（以前拉的，没记是哪个）` })),
    ],
  };
}

async function describe(db: AppDb, page: Raw[], labels: Map<string, string>): Promise<MailRow[]> {
  const mine = page.map((r) => ordersOf(r.process_result, r.answer));
  const names = await named(db, [...new Set(mine.flat())]);
  const refs = refsOf(page.map((r) => ({ id: r.id, source: r.source, externalId: r.external_id, subject: r.subject, sender: r.sender, at: new Date(r.received_at), hasText: r.has_text })));
  const rules = new Map((await rowsOf<{ address: string; rule: "useful" | "useless" }>(db, sql`SELECT address, rule FROM mail_sender_rules`)).map((x) => [x.address, x.rule]));
  return page.map((r, i): MailRow => {
    const address = oneAddress(r.sender);
    return {
      ref: refs[i]!,
      state: r.state,
      why: whyOf(r),
      orders: mine[i]!.map((orderId) => ({ id: orderId, ...(names.get(orderId) ?? { name: "那一单已经删了", no: null, gone: true as const }) })),
      reviewId: r.open_id,
      mark: r.mark,
      note: r.note,
      mailbox: boxName(r, labels),
      cleared: Boolean(r.process_result?.clearedAt),
      moved: Boolean(r.process_result?.movedAt),
      can: { useful: r.state !== "known" && r.state !== "review", move: r.state === "known" },
      address,
      rule: (address && rules.get(address)) || null,
    };
  });
}

/** 这几封现在的样子（动过以后只刷新这几行） */
export async function mailRowsById(db: AppDb, ids: readonly string[]): Promise<MailRow[]> {
  const want = ids.filter(isUuid);
  if (!want.length) return [];
  const rows = await rowsOf<Raw>(db, sql`WITH ${base(await amazonMails(db))} SELECT a.* FROM a WHERE a.id IN (${sql.join(want.map((x) => sql`${x}::uuid`), sql`, `)})`);
  return describe(db, rows, mailBoxLabels());
}

/** 这一次拉进来的，各种状态几封 */
export async function countsOfRun(db: AppDb, runId: string): Promise<Record<MailState, number>> {
  const counts = Object.fromEntries(MAIL_STATES.map((s) => [s, 0])) as Record<MailState, number>;
  for (const t of await rowsOf<{ state: MailState; n: number }>(db, sql`WITH ${base(await amazonMails(db))} SELECT a.state, count(*)::int AS n FROM a WHERE a.sync_run_id = ${runId}::uuid GROUP BY 1`)) counts[t.state] = t.n;
  return counts;
}

/** 这个发件地址有几封信归到单上了、几封在核实队列里等着 */
export async function statesFrom(db: AppDb, address: string): Promise<{ known: number; review: number }> {
  const rows = await rowsOf<{ sender: string | null; state: MailState }>(db, sql`WITH ${base(await amazonMails(db))} SELECT a.sender, a.state FROM a WHERE a.state IN ('known', 'review') AND a.sender ILIKE ${like(address)}`);
  const n = (state: MailState) => rows.filter((r) => r.state === state && oneAddress(r.sender) === address).length;
  return { known: n("known"), review: n("review") };
}
