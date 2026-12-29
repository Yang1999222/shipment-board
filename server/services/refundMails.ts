/**
 * 退款信里写的钱 → 提示「照信记」，点了才记（记的那一步在 services/refunds.ts）。
 *
 * - 只看退货、退款的信（isReturnMail），归到了某一单、写明了金额的。
 * - 已经退了的才算数（done）；信里说「收到货以后退」的也给出来，写明还没到账。同一单后来到了「已退款」的信，前面说会退的就不再提。
 * - 同一单、一样多的钱、说的是同一件的，几封算一笔。
 * - 这一单已经记过一样多的退款（包裹上记成「押金退回」的也算），几笔加起来正好一样多，或者来信以后在同一件上记的不比信里的少，就当记过了。别的件上记的、别的事退回来的钱不算。
 * - 照信记下的，在 source_records.process_result.refundMail 记着是哪几条费用：改过数也算记过，那几条删掉了又提。
 * - 点了「不用记」的，也在那里留记号，能撤销。
 */
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { RefundHint } from "../../shared/contracts/refundMail.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import { readRefundMail, refundedGoods, type RefundMail } from "../../shared/domain/refundMail.ts";
import { refundKey } from "../../shared/domain/refund.ts";
import { isReturnMail } from "../../shared/domain/returnMail.ts";
import type { AppDb } from "../db/client.ts";
import { keep } from "../db/keep.ts";
import { auditLogs, costEntries, orderItems, orderPackages, orders, sourceRecords, stockUnits } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { fail, type StockFail } from "./actionResult.ts";
import { shanghaiDay } from "./fxRates.ts";
import { isTrustedSender } from "./mailIngest/senders.ts";
import { isUuid } from "./trash.ts";

/** 看的表。多读了一张就要加进来。 */
export const REFUND_MAIL_TABLES = ["source_records", "orders", "order_items", "stock_units", "order_packages", "cost_entries"];

/** 所有的单，新的信在前。 */
export const refundHints = (db: AppDb): Promise<RefundHint[]> => keep(db, "refund_mails", REFUND_MAIL_TABLES, () => findHints(db), process.env.MAIL_TRUSTED_SENDERS);
export const refundHintsOf = async (db: AppDb, orderId: string): Promise<RefundHint[]> => (await refundHints(db)).filter((h) => h.orderId === orderId);

const orderOf = sql<string | null>`${sourceRecords.processResult}->>'orderId'`;
const mark = sql<{ did?: string; ids?: string[] } | null>`${sourceRecords.processResult}->'refundMail'`;
/** 信存下以后不变，读过一次就记住；不是退款信的记 null。 */
const known = new WeakMap<object, Map<string, (RefundMail & { body: string }) | null>>();

type Letter = { id: string; orderId: string; at: Date; skipped: boolean; /** 照它记下的那几条费用 */ booked: string[]; read: RefundMail & { body: string } };

async function letters(db: AppDb): Promise<Letter[]> {
  let memo = known.get(db);
  if (!memo) known.set(db, (memo = new Map()));
  const rows = await db
    .select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, at: sourceRecords.receivedAt, orderId: orderOf, mark })
    .from(sourceRecords)
    .where(and(eq(sourceRecords.processStatus, "processed"), isNotNull(sourceRecords.rawText), sql`${orderOf} IS NOT NULL`))
    .orderBy(desc(sourceRecords.receivedAt), sourceRecords.id);
  for (const r of rows) if (!memo.has(r.id) && !isReturnMail(r.subject)) memo.set(r.id, null);
  const fresh = rows.flatMap((r) => (memo.has(r.id) ? [] : [r.id]));
  for (let i = 0; i < fresh.length; i += 100)
    for (const m of await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, body: sourceRecords.rawText }).from(sourceRecords).where(inArray(sourceRecords.id, fresh.slice(i, i + 100)))) {
      const read = readRefundMail(m);
      memo.set(m.id, read && { ...read, body: m.body! });
    }
  return rows.flatMap((r) => {
    const read = memo.get(r.id);
    return read && isTrustedSender(r.sender) ? [{ id: r.id, orderId: r.orderId!, at: r.at, skipped: r.mark?.did === "skip", booked: r.mark?.ids ?? [], read }] : [];
  });
}

const cents = (n: number | string) => Math.round(Number(n) * 100);
const overlap = (a: readonly string[], b: readonly string[]) => a.some((x) => b.includes(x));
/** 说的可能是同一件：有一边没写是哪件的也算 */
const near = (a: readonly string[], b: readonly string[]) => !a.length || !b.length || overlap(a, b);

async function findHints(db: AppDb): Promise<RefundHint[]> {
  const found = (await letters(db)).filter((l) => isUuid(l.orderId));
  if (!found.length) return [];
  const ids = [...new Set(found.map((l) => l.orderId))];
  const [heads, every] = await Promise.all([
    db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, currency: orders.currency }).from(orders).where(inArray(orders.id, ids)),
    db
      .select({ id: stockUnits.id, orderId: orderItems.orderId, itemId: orderItems.id, packageId: stockUnits.packageId, surplus: stockUnits.surplus, name: orderItems.name })
      .from(stockUnits)
      .innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId))
      .where(inArray(orderItems.orderId, ids))
      .orderBy(asc(orderItems.id), asc(stockUnits.seq)),
  ]);
  const boxes = await db.select({ orderId: orderPackages.orderId, id: orderPackages.packageId }).from(orderPackages).where(inArray(orderPackages.orderId, ids));
  const units = every.filter((u) => !u.surplus);
  // 件数改少、多出来的那件上记过的退款也算
  const at = [...every, ...boxes].map((x) => x.id);
  const costs = at.length ? await db.select().from(costEntries).where(and(inArray(costEntries.scopeType, ["unit", "package"]), eq(costEntries.kind, "deposit_refund"), inArray(costEntries.scopeId, at))) : [];
  const byOrder = groupMap(found, (l) => l.orderId);
  const today = shanghaiDay();
  const out: RefundHint[] = [];
  for (const o of heads) {
    const own = units.filter((u) => u.orderId === o.id);
    // 单子取消了、没有货，没有地方记
    if (!own.length) continue;
    // 同一样东西写成几行的，合起来看
    const items = [...groupMap(own, (u) => u.name).values()];
    /** 分在几行、几个包裹里 */
    const spread = items.map((list) => new Set(list.map((u) => `${u.itemId}|${u.packageId}`)).size);
    const nameOf = (ids: readonly string[]) => {
      const said = items.filter((list) => !ids.length || list.some((u) => ids.includes(u.id)));
      return said.length > 1 ? `${said[0]![0]!.name} 等 ${said.length} 种` : said[0]![0]!.name;
    };
    const hints: RefundHint[] = [];
    for (const l of byOrder.get(o.id)!) {
      const currency = moneyKind(l.read, o.currency);
      const said = refundedGoods(l.read.body, items.map((list) => list[0]!.name));
      // 没写几件、又不止一件的，分在几个包裹里、只退其中几件的：说不准，留给人选
      const unsure = items.some((list, i) => said[i] !== 0 && list.length > 1 && (said[i] == null || (spread[i]! > 1 && said[i]! < list.length)));
      const unitIds = own.length === 1 ? [own[0]!.id] : unsure ? [] : items.flatMap((list, i) => list.slice(0, said[i] ?? 1).map((u) => u.id));
      const day = [shanghaiDay(l.at), today].sort()[0]!;
      const amount = String(l.read.amount);
      const same = hints.find((h) => h.amount === amount && h.currency === currency && near(h.unitIds, unitIds));
      if (same) {
        if (!same.unitIds.length) Object.assign(same, { unitIds, name: nameOf(unitIds) });
        // 新的在前，先来的那封多半只说会退；反过来的，照说已退的那封
        if (l.read.done && !same.done) Object.assign(same, { mailIds: [l.id, ...same.mailIds], day, done: true, reason: l.read.reason, kept: l.read.kept });
        else same.mailIds.push(l.id);
      } else
        hints.push({
          orderId: o.id, orderNo: o.orderNo, platform: o.platform, name: nameOf(unitIds),
          mailIds: [l.id], day, amount, currency, done: l.read.done, reason: l.read.reason, kept: l.read.kept, unitIds,
        });
    }
    // 「不用记」的要先一起算：后来说已退的那封不用记，前面说会退的也不该又冒出来
    const no = new Set(byOrder.get(o.id)!.flatMap((l) => (l.skipped ? [l.id] : [])));
    const by = new Map(byOrder.get(o.id)!.map((l) => [l.id, l.booked]));
    /** 和这几件是同一样东西的所有件 */
    const kin = (ids: readonly string[]) => items.flatMap((list) => (list.some((u) => ids.includes(u.id)) ? list.map((u) => u.id) : []));
    out.push(...unbooked(hints, by, kin, costs.filter((c) => every.some((u) => u.orderId === o.id && u.id === c.scopeId) || boxes.some((b) => b.orderId === o.id && b.id === c.scopeId))).filter((h) => !h.mailIds.some((id) => no.has(id))));
  }
  return out.sort((a, b) => b.day.localeCompare(a.day) || a.orderId.localeCompare(b.orderId));
}

/** 只写了 ¥ 或 $ 的，照这一单登记的币种 */
function moneyKind(read: RefundMail, order: string | null): string {
  const family = read.currency === "JPY" ? ["JPY", "CNY"] : read.currency === "USD" ? ["USD", "CAD", "AUD", "SGD", "HKD"] : [];
  return read.loose && order && family.includes(order) ? order : read.currency;
}

const total = (list: readonly { cents: number }[]) => list.reduce((n, x) => n + x.cents, 0);

/** 去掉已经记过的。hints 新的在前；by = 每封信照着记下的是哪几条费用。 */
function unbooked(hints: RefundHint[], by: ReadonlyMap<string, string[]>, kin: (ids: readonly string[]) => string[], costs: (typeof costEntries.$inferSelect)[]): RefundHint[] {
  const booked = [...groupMap(costs, refundKey).values()].map((list) => ({ ids: list.map((c) => c.id), currency: list[0]!.currency, day: shanghaiDay(list[0]!.paidAt), cents: total(list.map((c) => ({ cents: cents(c.amount) }))), units: list.flatMap((c) => (c.scopeType === "unit" ? [c.scopeId] : [])) }));
  const done = hints.filter((h) => h.done);
  const free = new Set(booked);
  // 照信记下的：就是那几笔，数改过也是
  const from = new Map(hints.map((h) => [h, booked.filter((b) => h.mailIds.some((id) => by.get(id)?.some((x) => b.ids.includes(x))))]));
  const taken = (h: RefundHint) => from.get(h)!.length > 0;
  for (const h of done) for (const b of from.get(h)!) free.delete(b);
  /** 还没到账就先记了的：之后说已退的那封，数不一样也是这一笔 */
  const early = new Set(hints.flatMap((h) => (h.done ? [] : from.get(h)!)));
  // 一样多的先一笔对一笔
  const rest = done.filter((h) => !taken(h)).map((hint) => ({ hint, cents: cents(hint.amount) })).filter((h) => {
    const like = [...free].filter((b) => b.currency === h.hint.currency && b.cents === h.cents);
    // 一行几件的，记在哪一件上都算
    const hit = like.find((b) => overlap(b.units, h.hint.unitIds)) ?? like.find((b) => near(kin(b.units), h.hint.unitIds));
    if (hit) free.delete(hit);
    return !hit;
  });
  const left = rest.filter((h) => {
    const mine = [...free].filter((b) => b.currency === h.hint.currency);
    const others = rest.filter((x) => x.hint.currency === h.hint.currency);
    // 几笔合起来记的、一笔拆开记的
    if (total(mine) === total(others) || mine.some((b) => early.has(b) && near(b.units, h.hint.unitIds))) return false;
    // 照信记的时候改过数的：记在同一件上，不早于来信那天
    const on = mine.filter((b) => b.day >= h.hint.day && overlap(b.units, h.hint.unitIds));
    return !on.length || total(on) < total(others.filter((x) => on.some((b) => overlap(b.units, x.hint.unitIds))));
  });
  // 说会退的：同一件后来到了「已退款」的信，或者那天以后记过退款，就不用再提；同一件说过几次的只留最新那封
  const coming: RefundHint[] = [];
  for (const h of hints)
    if (!h.done && !taken(h) && ![...done, ...coming].some((d) => (coming.includes(d) || d.day >= h.day) && near(d.unitIds, h.unitIds)) && !booked.some((b) => b.day >= h.day && near(b.units, h.unitIds))) coming.push(h);
  return [...left.map((h) => h.hint), ...coming];
}

/** 照这几封信记退款之前：还提着才能记，不然是别处记过了。返回说这一笔的所有信。 */
export async function refundMailsToBook(db: AppDb, orderId: string, mailIds: readonly unknown[]): Promise<string[] | StockFail> {
  const hint = (await refundHintsOf(db, orderId)).find((h) => h.mailIds.some((id) => mailIds.includes(id)));
  return hint?.mailIds ?? fail(409, "这封信里的退款别处已经记过，或者点过「不用记」了，没有再记一遍。先看看这一单记过的退款；真的要再记一笔，到运单详情点「记一笔退款」。");
}
export const markBooked = (tx: AppDb, mailIds: string[], ids: string[]) =>
  tx.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || ${JSON.stringify({ refundMail: { did: "booked", ids } })}::jsonb` }).where(inArray(sourceRecords.id, mailIds));

/** 不用记（skip），或者撤销「不用记」。 */
export async function skipRefundMails(db: AppDb, body: Record<string, unknown>): Promise<{ ok: true } | StockFail> {
  const ids = [...new Set(Array.isArray(body.mailIds) ? body.mailIds : [])].filter((x): x is string => typeof x === "string" && isUuid(x)).slice(0, 100);
  if (!ids.length || typeof body.skip !== "boolean") return fail(400, "没说是哪封退款信");
  const next = body.skip
    ? sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || ${JSON.stringify({ refundMail: { did: "skip" } })}::jsonb`
    : sql`${sourceRecords.processResult} - 'refundMail'`;
  const rows = await db.update(sourceRecords).set({ processResult: next }).where(inArray(sourceRecords.id, ids)).returning({ id: sourceRecords.id });
  if (!rows.length) return fail(404, "这封信已经不在了");
  await db.insert(auditLogs).values(rows.map((r) => ({ actor: currentActor(), action: body.skip ? "refund_mail.skip" : "refund_mail.unskip", objectType: "source_record", objectId: r.id, summary: body.skip ? "退款信里的钱：不用记" : "退款信里的钱：又要记了", diff: {} })));
  return { ok: true };
}
