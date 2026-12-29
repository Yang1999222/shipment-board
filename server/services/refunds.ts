/**
 * 商家退回来的钱（v3.13.0）。不加表：分到退的那几件上，存成件上的费用（deposit_refund，减成本），
 * 一笔退款的几条是同一个事务里写的，创建时间一样，读的时候照它合回一笔。货也退回去的，同时按「退回商家」出库。
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { toCents } from "../../shared/domain/costing.ts";
import { refundKey, refundNote, SENT_BACK, splitRefund, type RefundView } from "../../shared/domain/refund.ts";
import { add } from "../../src/fx/core/money/index.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import type { AppDb } from "../db/client.ts";
import { costEntries, orderItems, orders, stockMoves, stockUnits } from "../db/schema.ts";
import { fail, type StockFail } from "./actionResult.ts";
import { costView, insertCost, isRefund, readCostInput, removeCost, restoreCost } from "./costs.ts";
import { loadFxIndex, normalizeCurrency } from "./fxRates.ts";
import { markBooked, refundMailsToBook } from "./refundMails.ts";
import { withOrder } from "./orders/lock.ts";
import { BATCH_MAX, restoreAsBefore, writeOffUnits } from "./stock/actions.ts";
import { ensureStock } from "./stock/reconcile.ts";
import { isUuid } from "./trash.ts";

const KIND = "deposit_refund";

/** 做到一半发现不行：抛出去，前面写的一起退回 */
class Stop extends Error {
  readonly why: StockFail;
  constructor(why: StockFail) {
    super(why.message);
    this.why = why;
  }
}

/** 锁住这一单，在一个事务里做完；半路停下的什么都不留。 */
async function inOrder<T extends { ok: true }>(db: AppDb, orderId: string, run: (tx: AppDb) => Promise<T>): Promise<T | StockFail> {
  await ensureStock(db);
  try {
    const done = await withOrder(db, orderId, run);
    return done.ok ? done : fail(404, done.message);
  } catch (e) {
    if (e instanceof Stop) return e.why;
    throw e;
  }
}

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
  return [...groupMap(rows, refundKey).values()].map((list) => {
    const views = list.map((r) => costView(r, fx));
    return {
      ids: list.map((r) => r.id),
      amount: views.reduce((sum, v) => add(sum, v.amount), "0"),
      currency: list[0]!.currency,
      cny: views.some((v) => v.cny == null) ? null : views.reduce((sum, v) => add(sum, v.cny!), "0"),
      day: views[0]!.paidDay,
      note: refundNote(list[0]!.note),
      // 件数改少过的，两条会记在同一件上：只列一次
      units: [...new Set(list.map((r) => r.scopeId))].map((id) => {
        const u = byId.get(id)!;
        return { id: u.id, name: u.name, seq: u.seq, of: u.of, sentBack: u.state === "written_off" && lastOut.get(u.id) === `出库：${SENT_BACK}` };
      }),
    };
  });
}

/** 记一笔退款。body：amount、currency、paidDay、note、unitIds（退的是哪几件）、back（货退回去了，从库存去掉）、mailIds（照着哪几封退款信记的，可不给）。 */
export async function addRefund(db: AppDb, orderId: string, body: Record<string, unknown>, now = new Date()): Promise<{ ok: true; ids: string[]; out: string[] } | StockFail> {
  const input = readCostInput({ ...body, kind: KIND }, now);
  if (!input.ok) return input;
  const c = input.value;
  const want = [...new Set(Array.isArray(body.unitIds) ? body.unitIds : [])];
  if (!want.length) return fail(400, "选一下退的是哪几件");
  if (typeof body.back !== "boolean") return fail(400, "选一下货有没有退回去");
  await ensureStock(db);
  const mails = Array.isArray(body.mailIds) && body.mailIds.length ? await refundMailsToBook(db, orderId, body.mailIds) : [];
  if (!Array.isArray(mails)) return mails;
  return inOrder(db, orderId, async (tx) => {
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
    if (mails.length) await markBooked(tx, mails, ids);
    const out = body.back ? picked.filter((u) => u.state !== "written_off").map((u) => u.id) : [];
    if (out.length) {
      const r = await writeOffUnits(tx, out, SENT_BACK, c.note, now);
      if (!r.ok) throw new Stop(r);
    }
    return { ok: true as const, ids, out };
  });
}

const idsOf = (raw: unknown) => [...new Set(Array.isArray(raw) ? raw : [])] as string[];
const badIds = (ids: string[]) => !ids.length || ids.length > BATCH_MAX || !ids.every(isUuid);

/**
 * 删掉一笔退款（ids = 它分在每件上的那几条）。刚记完就撤销的带上 out（那次一起出库的件），
 * 一起放回库存，原来上架着的还是上架。要么全做，要么都不动。
 */
export async function removeRefund(db: AppDb, orderId: string, body: Record<string, unknown>, now = new Date()): Promise<{ ok: true } | StockFail> {
  const ids = idsOf(body.ids);
  const out = idsOf(body.out);
  if (badIds(ids) || (out.length && badIds(out))) return fail(400, "没说是哪一笔退款");
  return inOrder(db, orderId, async (tx) => {
    const own = new Set((await unitsOf(tx, orderId)).map((u) => u.id));
    const rows = await tx.select().from(costEntries).where(inArray(costEntries.id, ids));
    if (!rows.length) throw new Stop(fail(404, "这笔退款已经删掉了"));
    if (rows.some((r) => !isRefund(r) || !own.has(r.scopeId)) || out.some((id) => !own.has(id))) throw new Stop(fail(404, "有件已经不在这一单里了，刷新后再试。"));
    for (const r of rows) await removeCost(tx, r.id);
    if (out.length) {
      const r = await restoreAsBefore(tx, out, now);
      if (!r.ok) throw new Stop(r);
    }
    return { ok: true as const };
  });
}

/** 把刚删掉的一笔退款放回来：几条一起回来，有一条放不回就都不放。 */
export async function restoreRefund(db: AppDb, orderId: string, body: Record<string, unknown>): Promise<{ ok: true } | StockFail> {
  const ids = idsOf(body.ids);
  if (badIds(ids)) return fail(400, "没说是哪一笔退款");
  return inOrder(db, orderId, async (tx) => {
    for (const id of ids) {
      const r = await restoreCost(tx, id);
      if (!r.ok) throw new Stop(fail(r.status, r.message));
    }
    const own = new Set((await unitsOf(tx, orderId)).map((u) => u.id));
    const rows = await tx.select().from(costEntries).where(inArray(costEntries.id, ids));
    if (rows.some((r) => !isRefund(r) || !own.has(r.scopeId))) throw new Stop(fail(404, "这笔退款不是这一单的"));
    return { ok: true as const };
  });
}
