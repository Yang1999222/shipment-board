/**
 * 退款信里写的钱 → 提示「照信记」，点了才记（记的那一步在 services/refunds.ts）。
 *
 * - 只看退货、退款的信（isReturnMail），归到了某一单、写明了金额的。
 * - 已经退了的才算数（done）；信里说「收到货以后退」的也给出来，写明还没到账。同一单后来到了「已退款」的信，前面说会退的就不再提。
 * - 同一单、一样多的钱、说的是同一件的，几封算一笔。
 * - 这一单已经记过一样多的退款（包裹上记成「押金退回」的也算），或者记过的加起来不比信里的少，就当记过了。
 * - 点了「不用记」的，在 source_records.process_result.refundMail 留记号，能撤销。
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
const skipped = sql<boolean>`${sourceRecords.processResult}->'refundMail'->>'did' = 'skip' IS TRUE`;
/** 信存下以后不变，读过一次就记住；不是退款信的记 null。 */
const known = new WeakMap<object, Map<string, (RefundMail & { body: string }) | null>>();

type Letter = { id: string; orderId: string; at: Date; skipped: boolean; read: RefundMail & { body: string } };

async function letters(db: AppDb): Promise<Letter[]> {
  let memo = known.get(db);
  if (!memo) known.set(db, (memo = new Map()));
  const rows = await db
    .select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, at: sourceRecords.receivedAt, orderId: orderOf, skipped })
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
    return read && isTrustedSender(r.sender) ? [{ id: r.id, orderId: r.orderId!, at: r.at, skipped: Boolean(r.skipped), read }] : [];
  });
}

const cents = (n: number | string) => Math.round(Number(n) * 100);
const overlap = (a: readonly string[], b: readonly string[]) => a.some((x) => b.includes(x));

async function findHints(db: AppDb): Promise<RefundHint[]> {
  const found = (await letters(db)).filter((l) => isUuid(l.orderId));
  if (!found.length) return [];
  const ids = [...new Set(found.map((l) => l.orderId))];
  const [heads, units] = await Promise.all([
    db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, currency: orders.currency }).from(orders).where(inArray(orders.id, ids)),
    db
      .select({ id: stockUnits.id, orderId: orderItems.orderId, itemId: orderItems.id, name: orderItems.name })
      .from(stockUnits)
      .innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId))
      .where(and(inArray(orderItems.orderId, ids), eq(stockUnits.surplus, false)))
      .orderBy(asc(orderItems.id), asc(stockUnits.seq)),
  ]);
  const boxes = await db.select({ orderId: orderPackages.orderId, id: orderPackages.packageId }).from(orderPackages).where(inArray(orderPackages.orderId, ids));
  const at = [...units, ...boxes].map((x) => x.id);
  const costs = at.length ? await db.select().from(costEntries).where(and(inArray(costEntries.scopeType, ["unit", "package"]), eq(costEntries.kind, "deposit_refund"), inArray(costEntries.scopeId, at))) : [];
  const byOrder = groupMap(found, (l) => l.orderId);
  const today = shanghaiDay();
  const out: RefundHint[] = [];
  for (const o of heads) {
    const own = units.filter((u) => u.orderId === o.id);
    // 单子取消了、没有货，没有地方记
    if (!own.length) continue;
    const items = [...groupMap(own, (u) => u.itemId).values()];
    const hints: RefundHint[] = [];
    for (const l of byOrder.get(o.id)!) {
      const currency = moneyKind(l.read, o.currency);
      const said = refundedGoods(l.read.body, items.map((list) => list[0]!.name));
      const unitIds = own.length === 1 ? [own[0]!.id] : items.flatMap((list, i) => list.slice(0, said[i]).map((u) => u.id));
      const amount = String(l.read.amount);
      const same = hints.find((h) => h.amount === amount && h.currency === currency && (!h.unitIds.length || !unitIds.length || overlap(h.unitIds, unitIds)));
      // 新的在前：先来的那封多半只说会退
      if (same) same.mailIds.push(l.id);
      else
        hints.push({
          orderId: o.id, orderNo: o.orderNo, platform: o.platform, name: items.length > 1 ? `${own[0]!.name} 等 ${items.length} 种` : own[0]!.name,
          mailIds: [l.id], day: [shanghaiDay(l.at), today].sort()[0]!, amount, currency, done: l.read.done, reason: l.read.reason, kept: l.read.kept, unitIds,
        });
    }
    // 「不用记」的要先一起算：后来说已退的那封不用记，前面说会退的也不该又冒出来
    const no = new Set(byOrder.get(o.id)!.flatMap((l) => (l.skipped ? [l.id] : [])));
    out.push(...unbooked(hints, costs.filter((c) => own.some((u) => u.id === c.scopeId) || boxes.some((b) => b.orderId === o.id && b.id === c.scopeId))).filter((h) => !h.mailIds.some((id) => no.has(id))));
  }
  return out.sort((a, b) => b.day.localeCompare(a.day) || a.orderId.localeCompare(b.orderId));
}

/** 只写了 ¥ 或 $ 的，照这一单登记的币种 */
function moneyKind(read: RefundMail, order: string | null): string {
  const family = read.currency === "JPY" ? ["JPY", "CNY"] : read.currency === "USD" ? ["USD", "CAD", "AUD", "SGD", "HKD"] : [];
  return read.loose && order && family.includes(order) ? order : read.currency;
}

/** 去掉已经记过的。hints 新的在前。 */
function unbooked(hints: RefundHint[], costs: (typeof costEntries.$inferSelect)[]): RefundHint[] {
  const sum = new Map<string, number>();
  for (const c of costs) sum.set(c.currency, (sum.get(c.currency) ?? 0) + cents(c.amount));
  const booked = [...groupMap(costs, refundKey).values()].map((list) => ({ currency: list[0]!.currency, amount: list.reduce((n, c) => n + cents(c.amount), 0), units: list.flatMap((c) => (c.scopeType === "unit" ? [c.scopeId] : [])) }));
  const done = hints.filter((h) => h.done);
  const covered = (currency: string) => done.filter((h) => h.currency === currency).reduce((n, h) => n + cents(h.amount), 0) <= (sum.get(currency) ?? 0);
  const left = done.filter((h) => !covered(h.currency)).filter((h) => {
    const like = booked.filter((b) => b.currency === h.currency && b.amount === cents(h.amount));
    const hit = like.find((b) => overlap(b.units, h.unitIds)) ?? like.find((b) => !b.units.length || !h.unitIds.length);
    if (hit) booked.splice(booked.indexOf(hit), 1);
    return !hit;
  });
  // 说会退的：后来到了「已退款」的信，或者那天以后记过退款，就不用再提
  const coming = hints.filter((h) => !h.done && !done.some((d) => d.day >= h.day) && !costs.some((c) => shanghaiDay(c.paidAt) >= h.day));
  return [...left, ...coming.slice(0, 1)];
}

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
