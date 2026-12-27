/**
 * 每行商品分到了哪些包裹（「商品分配」和表格导入写的），记没记过「分开买」。foldRepeats 靠它分出同名的几行是记重复了，还是分开买的。
 *
 * 记号（order_items.raw 的 apart，是、不是）只在分配要跟着包裹没了的时候写：包裹从单上删掉、解绑、合并时并掉。
 * 包裹恢复回来、分配又看得出来了，就去掉；人在「商品分配」里改过再保存，也按保存的那份重新算，记号去掉。没记过的照旧从分配推，升级时一行都不改。
 *
 * 另一个记号 split（里面是订单编号）：这一单分过包裹，可是分配一条都不剩了。不记的话，货会被当成从没分过，全算进剩下的那个包裹。
 */
import { and, asc, eq, exists, inArray, notExists, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { apartMarks, foldRepeats, isApart, spareMarks, type BoxShare } from "../../../shared/domain/stock.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { packedGoods, type Packed, type PackedItem } from "../../../shared/domain/packed.ts";
import type { AppDb } from "../../db/client.ts";
import { costEntries, orderItemAllocations, orderItems, orderPackages, packages, saleLines, stockUnits } from "../../db/schema.ts";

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
 * 分过的单，没分出去的不知道在哪：别的包裹取消了、删掉了，也不算剩下这个装的，和库存、「包裹和商品」卡片一样（parcels.ts 的 looseParcel）。
 * 取消了的包裹不等着装货，不写没分出去的。
 */
export async function packedOf(db: Pick<AppDb, "select">, links: readonly Link[], where?: SQL): Promise<(orderId: string, packageId: string) => Packed> {
  if (!links.length) return () => ({});
  const contents = await contentsOf(db, where);
  const of = new Map<string, Packed>();
  const half: { id: string; list: Link[] }[] = [];
  const boxesOf = new Map<string, BoxShare[]>();
  for (const [id, list] of groupMap(links, (l) => l.orderId)) {
    let packed = 0;
    for (const { packageId } of list) {
      const inside = contents(id, packageId);
      if (!inside) continue;
      packed++;
      of.set(spot(id, packageId), { contents: inside });
      for (const x of inside) boxesOf.set(x.itemId, [...(boxesOf.get(x.itemId) ?? []), { packageId, quantity: x.quantity }]);
    }
    if (packed && (list.length === 1 || packed < list.length)) half.push({ id, list });
  }
  const loose = half.length ? await leftOf(db, half.map((h) => h.id), boxesOf) : null;
  for (const { id, list } of half) {
    const left = loose!.get(id);
    // 就一个包裹、都在它里面：和没分过一样，写整单的
    if (list.length === 1 && !left?.length) of.delete(spot(id, list[0]!.packageId));
    if (!left?.length) continue;
    for (const { packageId, stage } of list) if (stage !== "cancelled" && !of.has(spot(id, packageId))) of.set(spot(id, packageId), { left });
  }
  return (orderId, packageId) => of.get(spot(orderId, packageId)) ?? {};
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

/** 一样商品在每个包裹里几件：改之前、改之后。`ids` 是这样商品的几行；`quantity` 现在一共几件，件数刚减过的要给 */
export type ShareMove = { ids: readonly string[]; from: ReadonlyMap<string, number>; to: ReadonlyMap<string, number>; quantity?: number };

/**
 * 人重新分了哪件在哪个包裹：库存里的件跟着挪。对账只会按序号补空位子，不知道挪走的是哪一件，还没定的会抢先坐进新的包裹。
 *
 * - 拿出来、还没说放哪的：不再算坐在那个包裹里，到手时间也不作数。上架、卖出、验过货的原地不动。
 * - 挪到别的包裹的：坐过去，到没到手由对账照那个包裹写。没动过的先挪。
 * - 件数减掉的：对账会去掉排在后面的几件（stock/reconcile.ts 的 keep，先后要一样）。先让它们站起来，对账之前打开卡片也不多算。
 */
export async function moveUnits(db: Pick<AppDb, "select" | "update">, moves: readonly ShareMove[]): Promise<void> {
  const sum = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  for (const { ids, from, to, quantity = Infinity } of moves) {
    if ([...from].every(([p, n]) => (to.get(p) ?? 0) >= n)) continue;
    const { id, packageId: box, saleState, checkedAt, seq } = stockUnits;
    const units = await db
      .select({ id, box, saleState, checkedAt, seq, sold: exists(db.select({ id: saleLines.stockUnitId }).from(saleLines).where(eq(saleLines.stockUnitId, id))), fee: exists(db.select({ id: costEntries.id }).from(costEntries).where(and(eq(costEntries.scopeType, "unit"), eq(costEntries.scopeId, id)))) })
      .from(stockUnits)
      .where(and(inArray(stockUnits.orderItemId, [...ids]), eq(stockUnits.surplus, false)));
    const touched = (u: (typeof units)[number]) => Number(u.saleState !== "unlisted" || Boolean(u.sold));
    units.sort((a, b) => touched(b) - touched(a) || (touched(a) ? 0 : Number(Boolean(b.fee)) - Number(Boolean(a.fee))) || a.seq - b.seq);
    const up = units.slice(quantity).filter((u) => !touched(u) && u.box);
    /** 留下的，先挪的在前 */
    const staying = units.slice(0, quantity).reverse();
    let loose = Math.min(sum(from), quantity) - sum(to);
    const going: typeof units = [];
    for (const [packageId, had] of from) {
      const mine = staying.filter((u) => u.box === packageId);
      const leave = Math.min(had, mine.length) - (to.get(packageId) ?? 0);
      const free = mine.filter((u) => u.saleState === "unlisted" && !u.checkedAt).slice(0, Math.max(0, Math.min(loose, leave)));
      loose -= free.length;
      up.push(...free);
      going.push(...mine.filter((u) => !free.includes(u)).slice(0, Math.max(0, leave - free.length)));
    }
    if (up.length) await db.update(stockUnits).set({ packageId: null, receivedAt: null }).where(inArray(stockUnits.id, up.map((u) => u.id)));
    for (const [packageId, n] of to) {
      const seats = going.splice(0, Math.max(0, n - (from.get(packageId) ?? 0)));
      if (seats.length) await db.update(stockUnits).set({ packageId }).where(inArray(stockUnits.id, seats.map((u) => u.id)));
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
