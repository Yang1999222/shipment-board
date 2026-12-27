/**
 * 每行商品分到了哪些包裹（「商品分配」和表格导入写的），记没记过「分开买」。foldRepeats 靠它分出同名的几行是记重复了，还是分开买的。
 *
 * 记号（order_items.raw 的 apart，是、不是）只在分配要跟着包裹没了的时候写：包裹从单上删掉、解绑、合并时并掉。
 * 包裹恢复回来、分配又看得出来了，就去掉；人在「商品分配」里改过再保存，也按保存的那份重新算，记号去掉。没记过的照旧从分配推，升级时一行都不改。
 */
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { apartMarks, foldRepeats, isApart, spareMarks, type BoxShare } from "../../../shared/domain/stock.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { packedGoods, type Packed, type PackedItem } from "../../../shared/domain/packed.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItemAllocations, orderItems, orderPackages, packages } from "../../db/schema.ts";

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
async function contentsOf(db: Pick<AppDb, "select">, where?: SQL): Promise<(orderId: string, packageId: string) => PackedItem[] | undefined> {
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

/** 这几单还没分到哪个包裹的那几样、几件。重复读出来的几行只算一份、取消了的不算，和库存、「包裹和商品」卡片一样。`boxesOf`：这行商品分到了哪些包裹（前面读过了，不再读一遍）。 */
async function leftOf(db: Pick<AppDb, "select">, orderIds: string[], boxesOf: ReadonlyMap<string, BoxShare[]>): Promise<Map<string, PackedItem[]>> {
  const { id, orderId, name, quantity, unitPrice, sku, cancelled, raw } = orderItems;
  const found = await db
    .select({ id, orderId, name, quantity, unitPrice, sku, cancelled, apart: sql<unknown>`${raw}->'apart'` })
    .from(orderItems)
    .where(inArray(orderId, orderIds))
    .orderBy(asc(id));
  const rows = found.map((r) => ({ ...r, boxes: boxesOf.get(r.id) ?? [], apart: isApart(r) }));
  const put = (itemId: string) => (boxesOf.get(itemId) ?? []).reduce((n, b) => n + b.quantity, 0);
  return new Map([...groupMap(rows, (r) => r.orderId)].map(([order, own]) => [order, foldRepeats(own).flatMap((line) => {
    const loose = line.quantity - [line.id, ...line.repeats].reduce((n, x) => n + put(x), 0);
    return !line.cancelled && loose > 0 ? [{ itemId: line.id, quantity: loose }] : [];
  })]));
}

type Link = { orderId: string; packageId: string; stage: string };

/**
 * 每个包裹写哪几样（packed.ts）。`links`：这几单各挂着哪些包裹，要给全；`where`：只看这几单的商品行，不给就是全部。
 * 每单都只有一个包裹的（改一单时多半是这样），不用问数据库。
 * 别的包裹都取消了、只剩一个的，没分出去的都在它里面，和库存、「包裹和商品」卡片一样；取消了的包裹不等着装货，不写没分出去的。
 */
export async function packedOf(db: Pick<AppDb, "select">, links: readonly Link[], where?: SQL): Promise<(orderId: string, packageId: string) => Packed> {
  const split = [...groupMap(links, (l) => l.orderId)].filter(([, list]) => list.length > 1);
  if (!split.length) return () => ({});
  const contents = await contentsOf(db, where);
  const of = new Map<string, Packed>();
  const half: { id: string; list: Link[]; only: boolean }[] = [];
  const boxesOf = new Map<string, BoxShare[]>();
  for (const [id, list] of split) {
    let packed = 0;
    for (const { packageId } of list) {
      const inside = contents(id, packageId);
      if (!inside) continue;
      packed++;
      of.set(spot(id, packageId), { contents: inside });
      for (const x of inside) boxesOf.set(x.itemId, [...(boxesOf.get(x.itemId) ?? []), { packageId, quantity: x.quantity }]);
    }
    const live = list.filter((l) => l.stage !== "cancelled");
    const only = live.length === 1;
    if (packed && (only || packed < list.length)) half.push({ id, list: live, only });
  }
  const loose = half.length ? await leftOf(db, half.map((h) => h.id), boxesOf) : null;
  for (const { id, list, only } of half) {
    const left = loose!.get(id);
    if (!left?.length) continue;
    for (const { packageId } of list) {
      const key = spot(id, packageId);
      const inside = of.get(key)?.contents;
      if (only) of.set(key, { contents: together(inside ?? [], left) });
      else if (!inside) of.set(key, { left });
    }
  }
  return (orderId, packageId) => of.get(spot(orderId, packageId)) ?? {};
}

/** 两份合成一份，同一样的件数加起来 */
function together(a: readonly PackedItem[], b: readonly PackedItem[]): PackedItem[] {
  const more = new Map(b.map((x) => [x.itemId, x.quantity]));
  return [...a.map((x) => ({ ...x, quantity: x.quantity + (more.get(x.itemId) ?? 0) })), ...b.filter((x) => !a.some((y) => y.itemId === x.itemId))];
}

/** 这几单里，分过包裹的单每个包裹写的商品名；没分过的给 undefined，照旧写整单的。 */
export async function packedNames(db: Pick<AppDb, "select">, orderIds: readonly string[]): Promise<(orderId: string, packageId: string) => string[] | undefined> {
  const ids = [...new Set(orderIds)];
  if (!ids.length) return () => undefined;
  const mine = inArray(orderItems.orderId, ids);
  const packed = await packedOf(db, await db.select({ orderId: orderPackages.orderId, packageId: orderPackages.packageId, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(inArray(orderPackages.orderId, ids)), mine);
  const items = groupMap(await db.select({ id: orderItems.id, orderId: orderItems.orderId, name: orderItems.name }).from(orderItems).where(mine).orderBy(asc(orderItems.id)), (i) => i.orderId);
  return (orderId, packageId) => {
    const goods = packedGoods(items.get(orderId) ?? [], packed(orderId, packageId));
    return goods ? [...new Set(goods.map((g) => g.item.name))] : undefined;
  };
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
