/**
 * 商家退回来的钱（v3.13.0）。不加表：分到退的那几件上，存成件上的费用（deposit_refund，减成本），
 * 一笔退款的几条是同一个事务里写的，创建时间一样，读的时候照它合回一笔。货也退回去的，同时按「退回商家」出库。
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { toCents } from "../../shared/domain/costing.ts";
import { SENT_BACK, splitRefund, type RefundView } from "../../shared/domain/refund.ts";
import { add } from "../../src/fx/core/money/index.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import type { AppDb } from "../db/client.ts";
import { costEntries, orderItems, orders, stockMoves, stockUnits } from "../db/schema.ts";
import { fail, type StockFail } from "./actionResult.ts";
import { costView, insertCost, readCostInput } from "./costs.ts";
import { loadFxIndex, normalizeCurrency } from "./fxRates.ts";
import { withOrder } from "./orders/lock.ts";
import { writeOffUnits } from "./stock/actions.ts";
import { ensureStock } from "./stock/reconcile.ts";

const KIND = "deposit_refund";

async function unitsOf(db: AppDb, orderId: string) {
  const rows = await db
    .select({ id: stockUnits.id, itemId: stockUnits.orderItemId, seq: stockUnits.seq, name: orderItems.name, state: stockUnits.saleState, surplus: stockUnits.surplus, item: stockUnits.itemCostCny })
    .from(stockUnits)
    .innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId))
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.id), asc(stockUnits.seq));
  const of = new Map<string, number>();
  for (const r of rows) of.set(r.itemId, (of.get(r.itemId) ?? 0) + 1);
  return rows.map((r) => ({ ...r, of: of.get(r.itemId)! }));
}

const refundRows = async (db: AppDb, unitIds: string[]) =>
  unitIds.length ? db.select().from(costEntries).where(and(eq(costEntries.scopeType, "unit"), eq(costEntries.kind, KIND), inArray(costEntries.scopeId, unitIds))).orderBy(asc(costEntries.createdAt), asc(costEntries.id)) : [];

/** 这一单记过的退款，先记的在前。 */
export async function orderRefunds(db: AppDb, orderId: string): Promise<RefundView[]> {
  const units = await unitsOf(db, orderId);
  const byId = new Map(units.map((u) => [u.id, u]));
  const rows = await refundRows(db, [...byId.keys()]);
  if (!rows.length) return [];
  const moves = await db.select({ id: stockMoves.stockUnitId, reason: stockMoves.reason, at: stockMoves.at }).from(stockMoves).where(inArray(stockMoves.stockUnitId, rows.map((r) => r.scopeId))).orderBy(asc(stockMoves.at));
  const lastOut = new Map(moves.filter((m) => m.reason?.startsWith("出库：")).map((m) => [m.id, m.reason]));
  const fx = await loadFxIndex(db);
  return [...groupMap(rows, (r) => `${r.createdAt.toISOString()}|${r.currency}|${r.paidAt.toISOString()}|${r.note ?? ""}`).values()].map((list) => {
    const views = list.map((r) => costView(r, fx));
    return {
      ids: list.map((r) => r.id),
      amount: views.reduce((sum, v) => add(sum, v.amount), "0"),
      currency: list[0]!.currency,
      cny: views.some((v) => v.cny == null) ? null : views.reduce((sum, v) => add(sum, v.cny!), "0"),
      day: views[0]!.paidDay,
      note: list[0]!.note,
      units: list.map((r) => {
        const u = byId.get(r.scopeId)!;
        return { id: u.id, name: u.name, seq: u.seq, of: u.of, sentBack: u.state === "written_off" && lastOut.get(u.id) === `出库：${SENT_BACK}` };
      }),
    };
  });
}

/** 记一笔退款。body：amount、currency、paidDay、note、unitIds（退的是哪几件）、back（货退回去了，从库存去掉）。 */
export async function addRefund(db: AppDb, orderId: string, body: Record<string, unknown>, now = new Date()): Promise<{ ok: true; ids: string[]; out: string[] } | StockFail> {
  const input = readCostInput({ ...body, kind: KIND }, now);
  if (!input.ok) return input;
  const c = input.value;
  const want = [...new Set(Array.isArray(body.unitIds) ? body.unitIds : [])];
  if (!want.length) return fail(400, "选一下退的是哪几件");
  if (typeof body.back !== "boolean") return fail(400, "选一下货有没有退回去");
  await ensureStock(db);
  class Stop extends Error {
    readonly why: StockFail;
    constructor(why: StockFail) {
      super(why.message);
      this.why = why;
    }
  }
  try {
    const done = await withOrder(db, orderId, async (tx) => {
      const all = await unitsOf(tx, orderId);
      const picked = all.filter((u) => want.includes(u.id) && !u.surplus);
      if (picked.length !== want.length) throw new Stop(fail(404, "有件已经不在这一单里了，刷新后再选。"));
      const [o] = await tx.select({ amount: orders.amount, currency: orders.currency }).from(orders).where(eq(orders.id, orderId));
      if (o?.amount != null && normalizeCurrency(o.currency) === c.currency) {
        const before = (await refundRows(tx, all.map((u) => u.id))).filter((r) => r.currency === c.currency).reduce((n, r) => n + Number(r.amount), 0);
        if (before + Number(c.amount) > Number(o.amount) + 0.005)
          throw new Stop(fail(400, `退款比实付还多：这一单实付 ${Number(o.amount)} ${c.currency}${before ? `，已经记过退款 ${Math.round(before * 100) / 100}` : ""}。`));
      }
      const shares = splitRefund(c.amount, c.currency, picked.map((u) => toCents(u.item)));
      const ids: string[] = [];
      for (const [i, u] of picked.entries()) if (Number(shares[i]) > 0) ids.push((await insertCost(tx, "unit", u.id, { ...c, amount: shares[i]! })).id);
      const out = body.back ? picked.filter((u) => u.state !== "written_off").map((u) => u.id) : [];
      if (out.length) {
        const r = await writeOffUnits(tx, out, SENT_BACK, c.note, now);
        if (!r.ok) throw new Stop(r);
      }
      return { ok: true as const, ids, out };
    });
    return done.ok ? done : fail(404, done.message);
  } catch (e) {
    if (e instanceof Stop) return e.why;
    throw e;
  }
}
