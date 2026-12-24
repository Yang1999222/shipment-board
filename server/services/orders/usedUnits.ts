/** 一件货有没有被人动过：动过的件带着上架、卖出、出库、验货、费用记录，合并订单时一件都不能丢。 */
import { and, eq, inArray, ne } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { costEntries, saleLines, stockMoves, stockUnits } from "../../db/schema.ts";

export type UnitRow = typeof stockUnits.$inferSelect;
export type UnitUse = { unit: UnitRow; /** 上过架、卖过或出过库；false = 只标过验货或记过费用 */ traded: boolean };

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
  const costs = new Set((await db.select({ id: costEntries.scopeId }).from(costEntries).where(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, ids)))).map((r) => r.id));
  const used: UnitUse[] = [];
  const idle: UnitRow[] = [];
  for (const unit of units) {
    const traded = unit.saleState !== "unlisted" || unit.listingId != null || lines.has(unit.id) || tradedBefore.has(unit.id);
    if (traded || moved.has(unit.id) || costs.has(unit.id) || unit.needsCheck || unit.checkedAt) used.push({ unit, traded });
    else idle.push(unit);
  }
  return { used, idle };
}
