/**
 * 每行商品分到了哪些包裹（「商品分配」和表格导入写的），记没记过「分开买」。foldRepeats 靠它分出同名的几行是记重复了，还是分开买的。
 *
 * 记号（order_items.raw 的 apart，是、不是）只在分配要跟着包裹没了的时候写：包裹从单上删掉、解绑、合并时并掉。
 * 包裹恢复回来、分配又看得出来了，就去掉；人在「商品分配」里改过再保存，也按保存的那份重新算，记号去掉。没记过的照旧从分配推，升级时一行都不改。
 */
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { apartMarks, isApart, spareMarks, type BoxShare } from "../../../shared/domain/stock.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { packedGoods, type PackedItem } from "../../../shared/domain/packed.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItemAllocations, orderItems, orderPackages } from "../../db/schema.ts";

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

const spot = (orderId: string, packageId: string) => `${orderId}|${packageId}`;

/**
 * 每个包裹里装着哪几样、几件，按单问（合过箱的一个包裹会有几单的货）；没分过的给 undefined。`where`：只看这几单的商品行。
 * 让数据库拼成一段文字、一次给回来：两千单的列表每次整张读都要它，一行一行给要慢好几倍（编号和数字里没有空格、逗号，拆得开）。
 */
export async function contentsOf(db: Pick<AppDb, "select">, where?: SQL): Promise<(orderId: string, packageId: string) => PackedItem[] | undefined> {
  const a = orderItemAllocations;
  const [row] = await db
    .select({ all: sql<string | null>`string_agg(concat_ws(' ', ${orderItems.orderId}, ${a.packageId}, ${a.orderItemId}, ${a.quantity}, CASE WHEN ${orderItems.cancelled} THEN 'x' END), ',' ORDER BY ${a.createdAt}, ${a.orderItemId})` })
    .from(a)
    .innerJoin(orderItems, eq(orderItems.id, a.orderItemId))
    .where(where);
  const of = new Map<string, PackedItem[]>();
  for (const one of row?.all?.split(",") ?? []) {
    const [orderId, packageId, itemId, quantity, cancelled] = one.split(" ") as [string, string, string, string, string?];
    const key = spot(orderId, packageId);
    const item: PackedItem = { itemId, quantity: Number(quantity), ...(cancelled ? { cancelled: true } : {}) };
    const list = of.get(key);
    if (list) list.push(item);
    else of.set(key, [item]);
  }
  return (orderId, packageId) => of.get(spot(orderId, packageId));
}

/** 这几单里，分过的包裹装着的商品名；没分过的给 undefined，照旧写整单的。 */
export async function packedNames(db: Pick<AppDb, "select">, orderIds: readonly string[]): Promise<(orderId: string, packageId: string) => string[] | undefined> {
  const ids = [...new Set(orderIds)];
  if (!ids.length) return () => undefined;
  const contents = await contentsOf(db, inArray(orderItems.orderId, ids));
  const items = groupMap(await db.select({ id: orderItems.id, orderId: orderItems.orderId, name: orderItems.name }).from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(asc(orderItems.id)), (i) => i.orderId);
  const links = groupMap(await db.select({ orderId: orderPackages.orderId }).from(orderPackages).where(inArray(orderPackages.orderId, ids)), (l) => l.orderId);
  return (orderId, packageId) => packedGoods(items.get(orderId) ?? [], contents(orderId, packageId), links.get(orderId)?.length ?? 0)?.map((g) => g.item.name);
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

/** 包裹恢复回来以后：分配看得出来了的，记号去掉，和删之前一样。 */
export async function dropSpareMarks(db: Pick<AppDb, "select" | "update">, orderIds: readonly string[]): Promise<void> {
  const rows = await db.select().from(orderItems).where(and(inArray(orderItems.orderId, [...orderIds]), sql`${orderItems.orderId} IN (SELECT ${orderItems.orderId} FROM ${orderItems} WHERE ${orderItems.raw}->'apart' IS NOT NULL)`));
  for (const [orderId, list] of groupMap(await withBoxes(db, rows), (r) => r.orderId)) {
    const spare = spareMarks(list);
    if (spare.length) await clearApart(db, orderId, spare);
  }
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
