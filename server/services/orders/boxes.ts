/**
 * 每行商品分到了哪些包裹（「商品分配」和表格导入写的），记没记过「分开买」。foldRepeats 靠它分出同名的几行是记重复了，还是分开买的。
 *
 * 记号（order_items.raw 的 apart，是、不是）只在分配要跟着包裹没了的时候写：包裹从单上删掉、解绑、合并时并掉。
 * 包裹恢复回来、分配又看得出来了，就去掉；人在「商品分配」里改过再保存，也按保存的那份重新算，记号去掉。没记过的照旧从分配推，升级时一行都不改。
 *
 * 另一个记号 split（里面是订单编号）：这一单分过包裹，可是分配一条都不剩了。不记的话，货会被当成从没分过，全算进剩下的那个包裹。
 */
import { and, desc, eq, exists, inArray, isNull, notExists, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { apartMarks, isApart, spareMarks, type BoxShare } from "../../../shared/domain/stock.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItemAllocations, orderItems, stockUnits } from "../../db/schema.ts";

/** 行多时整张表一起读，比列几千个编号快 */
const MANY = 500;

/** 给商品行补上 boxes（没分配过的是空的）和 apart。 */
export async function withBoxes<T extends { id: string; raw: unknown }>(db: Pick<AppDb, "select">, rows: readonly T[]): Promise<(T & { boxes: BoxShare[]; apart: boolean | null })[]> {
  if (!rows.length) return [];
  const found = await db
    .select({ itemId: orderItemAllocations.orderItemId, packageId: orderItemAllocations.packageId, quantity: orderItemAllocations.quantity })
    .from(orderItemAllocations)
    .where(rows.length > MANY ? undefined : inArray(orderItemAllocations.orderItemId, rows.map((r) => r.id)));
  const of = groupMap(found, (a) => a.itemId);
  return rows.map((r) => ({ ...r, boxes: of.get(r.id) ?? [], apart: isApart(r.raw) }));
}

/** 记上是不是分开买的；raw 里别的东西留着。 */
export async function markApart(db: Pick<AppDb, "update">, marks: ReadonlyMap<string, boolean>): Promise<void> {
  for (const apart of [true, false]) {
    const ids = [...marks].flatMap(([id, v]) => (v === apart ? [id] : []));
    if (ids.length) await db.update(orderItems).set({ raw: sql`(CASE WHEN jsonb_typeof(${orderItems.raw}) = 'object' THEN ${orderItems.raw} ELSE '{}'::jsonb END) || jsonb_build_object('apart', ${apart}::boolean)` }).where(inArray(orderItems.id, ids));
  }
}

/** 去掉这一单的记号；给了 itemIds 就只去掉这几行的。 */
export async function clearApart(db: Pick<AppDb, "update">, orderId: string, itemIds?: string[]): Promise<void> {
  await db.update(orderItems).set({ raw: sql`nullif(${orderItems.raw} - 'apart', '{}'::jsonb)` }).where(and(eq(orderItems.orderId, orderId), itemIds && inArray(orderItems.id, itemIds), sql`${orderItems.raw}->'apart' IS NOT NULL`));
}

/** 这一单一条分配都没有了，可是分过：记在每一行上，哪行以后去掉了都还在。还有分配的不用记。`itemIds`：合并时已经知道没有了，只记这几行。 */
export async function markSplit(db: Pick<AppDb, "select" | "update">, orderId: string, itemIds?: readonly string[]): Promise<void> {
  await db.update(orderItems).set({ raw: sql`(CASE WHEN jsonb_typeof(${orderItems.raw}) = 'object' THEN ${orderItems.raw} ELSE '{}'::jsonb END) || jsonb_build_object('split', ${orderId}::text)` })
    .where(itemIds ? inArray(orderItems.id, [...itemIds]) : and(eq(orderItems.orderId, orderId), notExists(sharesOfOrder(db, orderId))));
}
const sharesOfOrder = (db: Pick<AppDb, "select">, orderId: string) => {
  const it = alias(orderItems, "it");
  return db.select({ id: orderItemAllocations.orderItemId }).from(orderItemAllocations).innerJoin(it, eq(it.id, orderItemAllocations.orderItemId)).where(eq(it.orderId, orderId));
};

/** 去掉「分过」的记号 */
export async function clearSplit(db: Pick<AppDb, "update">, orderId: string, when?: SQL): Promise<void> {
  await db.update(orderItems).set({ raw: sql`nullif(${orderItems.raw} - 'split', '{}'::jsonb)` }).where(and(eq(orderItems.orderId, orderId), sql`${orderItems.raw}->'split' IS NOT NULL`, when));
}

/** 这一单装在这个包裹里的分配去掉（包裹从单上解绑）。去完一条都不剩的，记下分过。 */
export async function dropShares(db: Pick<AppDb, "select" | "update" | "delete">, orderId: string, packageId: string): Promise<void> {
  const mine = db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId));
  const gone = await db.delete(orderItemAllocations).where(and(eq(orderItemAllocations.packageId, packageId), inArray(orderItemAllocations.orderItemId, mine))).returning({ id: orderItemAllocations.orderItemId });
  if (gone.length) await markSplit(db, orderId);
}

/** 一样商品在每个包裹里几件：改之前、改之后。`ids` 是这样商品的几行 */
export type ShareMove = { ids: readonly string[]; from: ReadonlyMap<string, number>; to: ReadonlyMap<string, number> };

/**
 * 人把货从包裹里拿出来、还没说放哪的：不再算坐在那个包裹里，到手时间也不作数。
 * 只挪到别的包裹的不用管，对账会跟着分配走。上架、卖出、验过货的原地不动。
 */
export async function letGo(db: Pick<AppDb, "select" | "update">, moves: readonly ShareMove[]): Promise<void> {
  const sum = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  for (const { ids, from, to } of moves) {
    let loose = sum(from) - sum(to);
    for (const [packageId, had] of from) {
      const n = Math.min(loose, had - (to.get(packageId) ?? 0));
      if (n <= 0) continue;
      loose -= n;
      const units = await db.select({ id: stockUnits.id }).from(stockUnits)
        .where(and(inArray(stockUnits.orderItemId, [...ids]), eq(stockUnits.packageId, packageId), eq(stockUnits.saleState, "unlisted"), isNull(stockUnits.checkedAt))).orderBy(desc(stockUnits.seq)).limit(n);
      if (units.length) await db.update(stockUnits).set({ packageId: null, receivedAt: null }).where(inArray(stockUnits.id, units.map((u) => u.id)));
    }
  }
}

/** 包裹恢复回来以后：分配看得出来了的，记号去掉，和删之前一样。 */
export async function dropSpareMarks(db: Pick<AppDb, "select" | "update">, orderIds: readonly string[]): Promise<void> {
  const rows = await db.select().from(orderItems).where(and(inArray(orderItems.orderId, [...orderIds]), sql`${orderItems.orderId} IN (SELECT ${orderItems.orderId} FROM ${orderItems} WHERE ${orderItems.raw}->'apart' IS NOT NULL)`));
  for (const [orderId, list] of groupMap(await withBoxes(db, rows), (r) => r.orderId)) {
    const spare = spareMarks(list);
    if (spare.length) await clearApart(db, orderId, spare);
  }
  // 「分过」的：又有分配了，或者是合着时照保留的单记的、商品已经拆回来了
  for (const orderId of new Set(orderIds)) await clearSplit(db, orderId, or(exists(sharesOfOrder(db, orderId)), sql`${orderItems.raw}->>'split' <> ${orderId}`));
}

/** 这个包裹要从单上拿走了，趁分配还在：装着它的几单里，是不是分开买的照现在的记下来。`orderId`：只看这一单。 */
export async function keepApart(db: Pick<AppDb, "select" | "selectDistinct" | "update">, packageId: string, orderId?: string): Promise<void> {
  const owners = await db.selectDistinct({ id: orderItems.orderId }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId))
    .where(and(eq(orderItemAllocations.packageId, packageId), orderId ? eq(orderItems.orderId, orderId) : undefined));
  for (const o of owners) {
    const rows = await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, o.id)));
    await markApart(db, apartMarks(rows, (r) => r.boxes.filter((b) => b.packageId !== packageId)));
  }
}
