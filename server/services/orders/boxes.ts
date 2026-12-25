/** 每行商品分到了哪些包裹（「商品分配」和表格导入写的）。foldRepeats 靠它分出同名的几行是记重复了，还是分开买的。 */
import { inArray } from "drizzle-orm";
import type { BoxShare } from "../../../shared/domain/stock.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItemAllocations } from "../../db/schema.ts";

/** 行多时整张表一起读，比列几千个编号快 */
const MANY = 500;

/** 给商品行补上 boxes；没分配过的是空的。 */
export async function withBoxes<T extends { id: string }>(db: AppDb, rows: readonly T[]): Promise<(T & { boxes: BoxShare[] })[]> {
  if (!rows.length) return [];
  const found = await db
    .select({ itemId: orderItemAllocations.orderItemId, packageId: orderItemAllocations.packageId, quantity: orderItemAllocations.quantity })
    .from(orderItemAllocations)
    .where(rows.length > MANY ? undefined : inArray(orderItemAllocations.orderItemId, rows.map((r) => r.id)));
  const of = groupMap(found, (a) => a.itemId);
  return rows.map((r) => ({ ...r, boxes: of.get(r.id) ?? [] }));
}
