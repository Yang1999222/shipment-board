/** 一件货有没有被人动过：动过的件带着上架、卖出、出库、验货、费用记录，合并订单时一件都不能丢。 */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { costEntries, orderItems, saleLines, stockMoves, stockUnits } from "../../db/schema.ts";
import { isRefund } from "../costs.ts";

export type UnitRow = typeof stockUnits.$inferSelect;
export type UnitUse = { unit: UnitRow; /** 上过架、卖过或出过库；false = 只标过验货或记过费用 */ traded: boolean; /** 只是记过退款：删掉退款，就和没动过的一样 */ refunded: boolean };

const TRADE_MOVES = new Set(["listed", "sold", "written_off"]);

/** 返回这些商品下面动过的件，和没动过的件。 */
export async function unitsOfItems(db: AppDb, itemIds: string[]): Promise<{ used: UnitUse[]; idle: UnitRow[] }> {
  if (!itemIds.length) return { used: [], idle: [] };
  const units = await db.select().from(stockUnits).where(inArray(stockUnits.orderItemId, itemIds)).orderBy(stockUnits.orderItemId, stockUnits.seq);
  const ids = units.map((u) => u.id);
  if (!ids.length) return { used: [], idle: [] };
  const lines = new Set((await db.select({ id: saleLines.stockUnitId }).from(saleLines).where(inArray(saleLines.stockUnitId, ids))).map((r) => r.id));
  const moves = await db.select({ id: stockMoves.stockUnitId, to: stockMoves.to }).from(stockMoves).where(and(inArray(stockMoves.stockUnitId, ids), ne(stockMoves.actor, "system")));
  const moved = new Set(moves.map((m) => m.id));
  const tradedBefore = new Set(moves.filter((m) => TRADE_MOVES.has(m.to)).map((m) => m.id));
  const fees = await db.select().from(costEntries).where(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, ids)));
  const costs = new Set(fees.map((r) => r.scopeId));
  const other = new Set(fees.filter((r) => !isRefund(r)).map((r) => r.scopeId));
  const used: UnitUse[] = [];
  const idle: UnitRow[] = [];
  for (const unit of units) {
    const traded = unit.saleState !== "unlisted" || unit.listingId != null || lines.has(unit.id) || tradedBefore.has(unit.id);
    const touched = traded || moved.has(unit.id) || other.has(unit.id) || unit.needsCheck || unit.checkedAt != null;
    if (touched || costs.has(unit.id)) used.push({ unit, traded, refunded: !touched });
    else idle.push(unit);
  }
  return { used, idle };
}

export type UsedUnit = { name: string; seq: number; why: "sold" | "listed" | "written_off" };

/**
 * 这一单里动过的件：卖过的（取消、退货的也算，记录要靠它留着）、已上架、已出库。
 * `packageId`：订单还在、只拿掉这个包裹，只看坐在里面、现在还上架着、卖着、出了库的。取消、退货了的不算：
 * 记录跟着件留下，利润不再用它的成本；算进来的话，照提示取消了卖出还是删不掉。
 */
export async function usedUnits(tx: Pick<AppDb, "select">, orderId: string, packageId?: string): Promise<UsedUnit[]> {
  const rows = await tx
    .select({
      name: orderItems.name,
      seq: stockUnits.seq,
      state: stockUnits.saleState,
      soldBefore: sql<boolean>`EXISTS (SELECT 1 FROM ${saleLines} WHERE ${saleLines.stockUnitId} = ${stockUnits.id})`,
    })
    .from(stockUnits)
    .innerJoin(orderItems, eq(stockUnits.orderItemId, orderItems.id))
    .where(and(eq(orderItems.orderId, orderId), packageId ? eq(stockUnits.packageId, packageId) : undefined))
    .orderBy(orderItems.id, stockUnits.seq);
  return rows
    .map((r) => ({ ...r, soldBefore: r.soldBefore && !packageId }))
    .filter((r) => r.soldBefore || r.state !== "unlisted")
    .map((r) => ({ name: r.name, seq: r.seq, why: r.soldBefore || r.state === "sold" ? "sold" : r.state === "listed" ? "listed" : "written_off" }));
}

const WHYS = ["listed", "written_off", "sold"] as const;
const WHAT: Record<UsedUnit["why"], string> = { listed: "已上架", written_off: "已出库", sold: "有卖出记录" };
const WHOLE_TODO: Record<UsedUnit["why"], string> = { listed: "已上架的先下架", written_off: "已出库的先撤销出库", sold: "有卖出记录的订单要留着算利润，不能删" };
const PART_TODO: Record<UsedUnit["why"], string> = { listed: "下架", written_off: "撤销出库", sold: "点「取消卖出」（发过货的点「退货退回」）" };
const named = (list: readonly UsedUnit[], what = WHAT) => `${list.slice(0, 3).map((u) => `「${u.name.slice(0, 24)}」第 ${u.seq} 件（${what[u.why]}）`).join("、")}${list.length > 3 ? ` 等 ${list.length} 件` : ""}`;
const whysOf = (list: readonly UsedUnit[]) => WHYS.filter((w) => list.some((u) => u.why === w));

/** 整单删不了的原因。 */
export const usedMessage = (list: readonly UsedUnit[]): string => `${named(list)}还在库存里用着。${whysOf(list).map((w) => WHOLE_TODO[w]).join("；")}。`;

/** 订单还在、只拿掉一个包裹：里面有动过的件，拿掉以后利润和成本会变，先请人挪走。 */
export const usedInBoxMessage = (list: readonly UsedUnit[]): string => `${named(list, { ...WHAT, sold: "已卖出" })}在这个包裹里。先在「包裹和商品」里把它挪到别的包裹，或${whysOf(list).map((w) => PART_TODO[w]).join("、")}。`;
