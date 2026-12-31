/**
 * 从「最近删除」恢复一张被合掉的单时，把合并搬走的东西搬回去（trash.ts 的恢复调它）。
 * 只搬还在保留那张单上的；合并之后又被人改过、挪走的不动。
 */
import { and, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { orderNoKey } from "../../../shared/domain/orderNo.ts";
import { isSplit } from "../../../shared/domain/parcels.ts";
import type { OrderStatus } from "../../../src/domain/types.ts";
import type { AppDb } from "../../db/client.ts";
import {
  auditLogs, costEntries, deletedShipments, events, importBatchItems, mediaImages, notionMirrors, orderCategories, orderItemAllocations, orderItems, orderPackages, orders, orderTags, packageForwarding, packageInbound, packageLegs, packages, reviewItems, sourceRecords, stockMoves, stockUnits, tasks,
} from "../../db/schema.ts";
import { swapFeeKey } from "../feeKey.ts";
import { storedMails } from "../mailIngest/amounts.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { inTrash } from "../trashState.ts";
import { clearSplit, keepApart, withBoxes } from "./boxes.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { CANCELLED, cancelState, settleSummary, splitCancels } from "./mailCancel.ts";
import { feesBack } from "./mergeFees.ts";
import { amountTyped, moneyBeforeMails, type MoneyMove } from "./touched.ts";
import { sameNumberOrders, trackingOwners, trackingText } from "./queries.ts";
import { unitsBack } from "./unmergeUnits.ts";

const MOVED = { packages, packageLegs, orderItems, stockUnits, tasks, events, mediaImages, costEntries, notionMirrors, importBatchItems } as const satisfies Record<string, PgTable>;
export type MovedTable = keyof typeof MOVED;
export type Plain = string | number | boolean | null;

/** n = 先后。几张单先后改过同一处的才有：恢复时不一定倒着来，要交接。by = 因为并哪个包裹改的（v3.7.1 起） */
export type Moved = { t: MovedTable; id: string; own: string; from: Record<string, Plain>; to: Record<string, Plain>; n?: number; by?: string };
/** 只在 JSON 里记着编号的地方，换编号前后的样子。 */
export type TextSwap = { t: "source" | "review"; col: "processResult" | "candidates" | "resolution"; id: string; before: unknown; after: unknown; n: number };

/** 几张单各记过的同一笔费用，存着没算的一笔。twin = 替它算数的那笔；by、of = 这两笔各是哪几张单记的（mergeFees.ts） */
export type SpareFee = { id: string; by: string[]; twin: string; of: string[] };

export type MergeUndo = {
  keepId: string;
  dropId: string;
  /** 换了主人的行。own = 记主人的那一列：现在还等于 to 才搬回去 */
  moved: Moved[];
  /** 保留的单上改过的字段；现在还等于 to 才改回去 */
  filled: { f: string; from: unknown; to: unknown }[];
  /** 合并时给保留的单新加的 */
  added: { packages: string[]; tags: string[]; category: string | null; allocations: [itemId: string, packageId: string][]; forwarding: string[]; inbound: string[] };
  /** 编号换成了哪个：[原来的, 现在的]；现在没有对应的是 null */
  swap: [string, string | null][];
  texts: TextSwap[];
  /** 合并时已经记在保留的单上的信；不在里面的是合着时来的 */
  mails: string[];
  /** 更早删掉的包裹，在最近删除里的编号 */
  trash: { id: string; own: boolean; swap: [string, string][] }[];
  /** 合并前每件在哪个包裹、到手日期（那时还没到手的没有这一项）；多出来的件还有位置和成本（对账不再算它们）。o = 原来是哪张单的 */
  units: { id: string; o: string; set: Record<string, Plain> }[];
  /** 被搬来的件顶掉的件：合并时顶掉的都没动过；拆开别的单时，也可能是只标过验货的 */
  replaced: Record<string, unknown>[];
  /** 拆开别的单时先去掉的件，人动过它的记录（stock_moves）：件回来了一起放回去 */
  moves?: Record<string, unknown>[];
  /** 永久删除了的那几张留给保留的单的轨迹：和这张的重复，等这张把自己的拿走了才补 */
  lastEvents: Record<string, unknown>[];
  /** 后来又合进同一张、动过它带来的东西的单：它们恢复了才轮到这一张 */
  later: string[];
  /** 保留的单合并前的状态（v3.7.1 起） */
  keepStatus?: string;
  /** 保留的单自己分过包裹没有，不算合进来的单带来的（v3.11 起） */
  split?: boolean;
  /** 合并前就取消了的商品行，几张单的都在（v3.7.1 起） */
  off?: string[];
  /** 它带来的、合着时永久删除了的包裹，单号是什么（v3.7.1 起） */
  lost?: string[];
  /** 几张单各记过的同一笔费用，只算一笔：存在这里没算的（v3.14.0 起） */
  fees?: SpareFee[];
};

export const emptyUndo = (keepId: string, dropId: string): MergeUndo => ({
  keepId, dropId, moved: [], filled: [], added: { packages: [], tags: [], category: null, allocations: [], forwarding: [], inbound: [] }, swap: [], texts: [], mails: [], trash: [], units: [], replaced: [], lastEvents: [], later: [],
});

/** JSON 里整个等于某个编号的文字换成另一个（null = 没有了）；换完重复的去掉。转运费的记号里拼着包裹编号，也换。 */
export function swapIds(v: unknown, map: ReadonlyMap<string, string | null>): unknown {
  if (typeof v === "string") return map.has(v) ? map.get(v)! : swapFeeKey(v, map);
  if (Array.isArray(v)) {
    const out = v.map((x) => swapIds(x, map));
    if (JSON.stringify(out) === JSON.stringify(v)) return v;
    const seen = new Set<string>();
    return out.filter((x) => {
      const k = JSON.stringify(x && typeof x === "object" && "id" in x ? (x as { id: unknown }).id : x);
      return !seen.has(k) && Boolean(seen.add(k));
    });
  }
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swapIds(x, map)]));
  return v;
}

/** 恢复资料里的编号换成另一个：只换，不去重（同一行会记好几笔）。 */
export const swapAll = <T>(v: T, map: ReadonlyMap<string, string>): T => (map.size ? (JSON.parse(JSON.stringify(v), (_, x: unknown) => (typeof x === "string" ? (map.get(x) ?? x) : x)) as T) : v);

export const plain = (v: unknown) => JSON.stringify(v instanceof Date ? v.toISOString() : (v ?? null));

const asColumn = (col: PgColumn, v: unknown) => (typeof v === "string" && col.getSQLType().startsWith("timestamp") ? new Date(v) : (v ?? null));

/** at：什么时候合进来的 */
export type Other = { id: string; at: Date; payload: Record<string, unknown>; undo: MergeUndo; dirty: boolean };
/** 还并在同一张单里的别的单。 */
export async function stillMerged(tx: AppDb, u: Pick<MergeUndo, "keepId" | "dropId">): Promise<Other[]> {
  const rows = await tx.select({ id: deletedShipments.id, at: deletedShipments.deletedAt, v: deletedShipments.payload }).from(deletedShipments)
    .where(and(inTrash, ne(deletedShipments.orderId, u.dropId), sql`${deletedShipments.payload}->'merged'->0->>'keepId' = ${u.keepId}`));
  return rows.map((r) => ({ id: r.id, at: r.at, payload: r.v as Record<string, unknown>, undo: (r.v as unknown as { merged: MergeUndo[] }).merged[0]!, dirty: false }));
}

/** 合进了别的单、也改过同几封信、同几条核实项的（几层合并时才有）。 */
export async function sameTexts(tx: AppDb, u: MergeUndo): Promise<Other[]> {
  if (!u.texts.length) return [];
  const rows = await tx.select({ id: deletedShipments.id, at: deletedShipments.deletedAt, v: deletedShipments.payload }).from(deletedShipments)
    .where(and(inTrash, ne(deletedShipments.orderId, u.dropId), sql`${deletedShipments.payload}->'merged'->0->>'keepId' <> ${u.keepId}`, sql`(${deletedShipments.payload}->'merged'->0->'texts')::text ~ ${[...new Set(u.texts.map((t) => t.id))].join("|")}`));
  return rows.map((r) => ({ id: r.id, at: r.at, payload: r.v as Record<string, unknown>, undo: (r.v as unknown as { merged: MergeUndo[] }).merged[0]!, dirty: false }));
}

/** 放回原来的行之前：保留的单补上的字段、新加的关联先退掉。 */
export async function beforeUnmerge(tx: AppDb, u: MergeUndo, since: Date): Promise<void> {
  const [keep] = await tx.select().from(orders).where(eq(orders.id, u.keepId)).for("update");
  if (!keep) return;
  const cols = getTableColumns(orders) as Record<string, PgColumn>;
  // 合着时来的信把金额改成了整单的：先退掉，再退合并时补的。留着的话，这一张的货会担着整单的钱；退完少多少，shortOfWhole 会说
  const back: Record<string, unknown> = { ...(await moneyBeforeMails(tx, keep, u.dropId)) };
  const now: Record<string, unknown> = { ...keep, ...back };
  for (const { f, from, to } of u.filled) if (cols[f] && plain(now[f]) === plain(to)) back[f] = asColumn(cols[f], from);
  await tx.update(orders).set({ ...back, rowVersion: keep.rowVersion + 1, updatedAt: new Date() }).where(eq(orders.id, u.keepId));
  // 还合着的别的单也带来过同一个包裹、标签的，留着
  const others = await stillMerged(tx, u);
  const still = (k: "packages" | "tags") => new Set(others.flatMap((o) => o.undo.added[k]));
  const { added } = u;
  const boxes = added.packages.filter((id) => !still("packages").has(id));
  const labels = added.tags.filter((id) => !still("tags").has(id));
  if (boxes.length) await tx.delete(orderPackages).where(and(eq(orderPackages.orderId, u.keepId), inArray(orderPackages.packageId, boxes)));
  if (labels.length) await tx.delete(orderTags).where(and(eq(orderTags.orderId, u.keepId), inArray(orderTags.tagId, labels)));
  if (added.category) await tx.delete(orderCategories).where(and(eq(orderCategories.orderId, u.keepId), eq(orderCategories.categoryId, added.category)));
  // 还合着的别的单，把自己包裹里的货分在它的商品上的：商品要跟着它走，不带走
  const leaving = leavingItems(u);
  const spots = [...added.allocations, ...others.flatMap((o) => o.undo.added.allocations.filter(([itemId]) => leaving.has(itemId)))];
  for (const [itemId, packageId] of spots) await tx.delete(orderItemAllocations).where(and(eq(orderItemAllocations.orderItemId, itemId), eq(orderItemAllocations.packageId, packageId)));
  // 那个包裹合着时从保留的单上删掉了、还在最近删除里的：从那一条里去掉，不然恢复包裹时又挂上。合并前就删了的，里面是自己的，不动
  const extra = new Set(spots.map((a) => a.join("|")));
  const kept = extra.size ? await tx.select({ id: deletedShipments.id, v: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, eq(deletedShipments.orderId, u.keepId), gte(deletedShipments.deletedAt, since), inArray(deletedShipments.packageId, spots.map((a) => a[1])))) : [];
  for (const { id, v } of kept) {
    const p = v as Record<string, Rows>;
    const own = (p.orderItemAllocations ?? []).filter((a) => !extra.has(`${a.orderItemId}|${a.packageId}`));
    if (own.length < (p.orderItemAllocations?.length ?? 0)) await tx.update(deletedShipments).set({ payload: { ...p, orderItemAllocations: own } }).where(eq(deletedShipments.id, id));
  }
  if (added.forwarding.length) await tx.delete(packageForwarding).where(inArray(packageForwarding.packageId, added.forwarding));
  if (added.inbound.length) await tx.delete(packageInbound).where(inArray(packageInbound.packageId, added.inbound));
}

/** 原来的行放回去之后：搬走的东西搬回来。p = 放回去的行，since = 什么时候合的。返回要告诉人的话。 */
export async function afterUnmerge(tx: AppDb, u: MergeUndo, p: { orderItems?: Rows; packages?: Rows; stockUnits?: Rows }, since: Date): Promise<string[]> {
  const others = await stillMerged(tx, u);
  const all = [...others, ...(await sameTexts(tx, u))];
  const notes = await moveBack(tx, u, others, since, p.stockUnits ?? []);
  await feesBack(tx, u, others);
  // 保留的单自己没分过，是合着时别的单带来的分配删光了才记的
  if (u.split === false && !others.length) await clearSplit(tx, u.keepId);
  if (u.keepStatus == null && !others.length) await closeGaps(tx, u);
  await swapBack(tx, u, all);
  await mailsBack(tx, u, others);
  for (const o of all) if (o.dirty) await tx.update(deletedShipments).set({ payload: o.payload as Record<string, unknown[]> }).where(eq(deletedShipments.id, o.id));

  if (u.trash.length) {
    const was = new Map(u.trash.map((t) => [t.id, t]));
    for (const r of await tx.select({ id: deletedShipments.id, orderId: deletedShipments.orderId, v: deletedShipments.payload }).from(deletedShipments).where(inArray(deletedShipments.id, [...was.keys()]))) {
      const { own, swap } = was.get(r.id)!;
      const orderId = own && r.orderId === u.keepId ? u.dropId : r.orderId;
      await tx.update(deletedShipments).set({ orderId, payload: swapAll(r.v as Record<string, unknown[]>, new Map(swap.map(([from, to]) => [to, from]))) }).where(eq(deletedShipments.id, r.id));
      was.delete(r.id);
    }
    await straysBack(tx, u, [...was.values()].filter((t) => !t.own && t.swap.length));
  }
  const touched = u.moved.filter((m) => m.t === "packages").map((m) => m.id);
  const near = touched.length ? (await tx.select({ id: orderPackages.orderId }).from(orderPackages).where(inArray(orderPackages.packageId, touched))).map((r) => r.id) : [];
  // 几张一起恢复时，后一张会改到前一张的包裹：合进过这一单的都重算
  const once = (await tx.select({ diff: auditLogs.diff }).from(auditLogs).where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, "order.merge"), eq(auditLogs.objectId, u.keepId)))).flatMap((r) => (r.diff as { dropIds?: string[] } | null)?.dropIds ?? []);
  const alive = (await tx.select({ id: orders.id }).from(orders).where(inArray(orders.id, [u.keepId, u.dropId, ...near, ...once])).orderBy(orders.id)).map((r) => r.id);
  const stored = new Set([...(p.orderItems ?? []), ...(p.packages ?? [])].map((r) => String(r.id)));
  for (const m of u.moved) if (m.t === "orderItems") stored.delete(m.id);
  const { reopened, turned } = await splitCancels(tx, { keepId: u.keepId, dropId: u.dropId, swap: new Map(u.swap), off: u.off, stored });
  const dead = !others.length && !reopened && (await keepWasCancelled(tx, u));
  await keepStatus(tx, u.keepId, dead);
  for (const id of alive) {
    const status = await refreshOrderStatus(tx, id);
    if (id === u.dropId && turned.has(id)) await settleSummary(tx, id, status, true);
    if (id === u.keepId) await settleKeep(tx, id, status, turned.has(id));
    if (status !== "已签收" && (id === u.keepId || id === u.dropId)) await notHereYet(tx, id, [...others.flatMap((o) => o.undo.units), ...u.units]);
    await enqueueNotionMirrorJob(tx, id);
  }
  return others.length ? notes : [...notes, ...(await shortOfWhole(tx, u))];
}

/**
 * 合并前还没到手、合着时才算到手的件，退回在途：坐的包裹跟着别的单走了，或者不知道在哪个包裹、这张单自己又没到齐。
 * 不退的话，对账会当它到过手，一直算在手。没分过包裹的单不看日期，不用退；算到手以后人又动过的（上架、卖出、验货）也不退，和 arrivals.ts 一样。
 */
async function notHereYet(tx: AppDb, orderId: string, units: MergeUndo["units"]): Promise<void> {
  const items = await withBoxes(tx, await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId)));
  if (!items.some((i) => i.boxes.length || isSplit(i.raw, orderId))) return;
  const before = new Map(units.map((x) => [x.id, x.set]));
  const rows = await tx.select({ id: stockUnits.id, box: stockUnits.packageId }).from(stockUnits)
    .leftJoin(orderPackages, and(eq(orderPackages.orderId, orderId), eq(orderPackages.packageId, stockUnits.packageId)))
    .where(and(inArray(stockUnits.orderItemId, items.map((i) => i.id)), isNotNull(stockUnits.receivedAt), isNull(orderPackages.packageId)));
  const early = new Set(rows.flatMap((r) => {
    const was = before.get(r.id);
    return was && !was.receivedAt && (r.box || was.packageId == null) ? [r.id] : [];
  }));
  if (!early.size) return;
  const touched = new Set<string>();
  for (const m of await tx.select().from(stockMoves).where(inArray(stockMoves.stockUnitId, [...early])).orderBy(stockMoves.at)) {
    if (m.actor !== "system") touched.add(m.stockUnitId);
    else if (m.to === "inhand") touched.delete(m.stockUnitId);
  }
  const ids = [...early].filter((id) => !touched.has(id));
  if (ids.length) await tx.update(stockUnits).set({ receivedAt: null }).where(inArray(stockUnits.id, ids));
}

const PLAIN: readonly string[] = ["待发货", "运输中", "待取件", "待集运", "部分签收", "已签收"] satisfies OrderStatus[];

/** 件数照它的：合着时在保留的单上，拆开时跟它走的那几行商品。 */
export const leavingItems = (u: MergeUndo) => new Set(u.moved.flatMap((m) => (m.t === "orderItems" && m.from.orderId === u.dropId ? [m.id] : [])));

/**
 * 合着时人在「商品分配」、「包裹和商品」里重新分过的：照人分的，放回来的只补剩下的，不然一样商品会分得比买的多。
 * 拆开以后各归各的包裹：分到了另一张的包裹上的，去掉；并成一个的，回到自己原来那个。返回要放回来的分配。
 */
export async function keepResaved(tx: AppDb, u: MergeUndo, p: { orderPackages?: Rows; orderItemAllocations?: Rows }, since: Date): Promise<Rows | undefined> {
  const [saved] = await tx.select({ id: auditLogs.id }).from(auditLogs).where(and(eq(auditLogs.objectId, u.keepId), or(eq(auditLogs.action, "order.allocations_replace"), and(eq(auditLogs.action, "order.parcels"), sql`${auditLogs.diff}->>'assigned' = 'true'`)), gt(auditLogs.createdAt, since))).limit(1);
  if (!saved) return p.orderItemAllocations;
  const leaving = leavingItems(u);
  const linked = (orderId: string) => (p.orderPackages ?? []).flatMap((l) => (l.orderId === orderId ? [String(l.packageId)] : []));
  const theirs = new Set(linked(u.dropId));
  const ours = new Set([...linked(u.keepId), ...(await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, u.keepId))).map((l) => l.id)]);
  const rows = await tx.select({ a: orderItemAllocations, quantity: orderItems.quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).where(eq(orderItems.orderId, u.keepId));
  const own = (r: (typeof rows)[number]) => (leaving.has(r.a.orderItemId) ? theirs : ours);
  const astray = rows.filter((r) => !own(r).has(r.a.packageId));
  for (const id of new Set(astray.map((r) => r.a.packageId))) await keepApart(tx, id, u.keepId);
  const home = astray.flatMap((r) => {
    const from = u.swap.find(([x, to]) => to === r.a.packageId && own(r).has(x))?.[0];
    return from ? [{ ...r.a, packageId: from }] : [];
  });
  for (const { a } of astray) await tx.delete(orderItemAllocations).where(and(eq(orderItemAllocations.orderItemId, a.orderItemId), eq(orderItemAllocations.packageId, a.packageId)));
  const left = new Map(rows.map((r) => [r.a.orderItemId, r.quantity]));
  for (const a of [...rows.filter((r) => !astray.includes(r)).map((r) => r.a), ...home]) left.set(a.orderItemId, left.get(a.orderItemId)! - a.quantity);
  return [...home, ...(p.orderItemAllocations ?? []).flatMap((a) => {
    const id = String(a.orderItemId);
    const quantity = Math.min(Number(a.quantity), left.get(id) ?? Infinity);
    if (left.has(id)) left.set(id, left.get(id)! - Math.max(0, quantity));
    return quantity > 0 && !home.some((h) => h.orderItemId === id && h.packageId === a.packageId) ? [{ ...a, quantity }] : [];
  })];
}

/** 合着时已经恢复了的别的单：它和这一张共用的包裹，当时挂到了并成的那个上。这一张的包裹回来了，换回去。 */
async function straysBack(tx: AppDb, u: MergeUndo, gone: MergeUndo["trash"]): Promise<void> {
  if (!gone.length) return;
  const trashId = sql<string>`${auditLogs.diff}->>'trashId'`;
  const owner = new Map((await tx.select({ id: trashId, orderId: sql<string>`${auditLogs.diff}->>'orderId'` }).from(auditLogs).where(and(eq(auditLogs.action, "shipment.restore"), inArray(trashId, gone.map((t) => t.id))))).map((r) => [r.id, r.orderId]));
  const back = new Set((await tx.select({ id: packages.id }).from(packages).where(inArray(packages.id, gone.flatMap((t) => t.swap.map(([from]) => from))))).map((p) => p.id));
  for (const t of gone) {
    const orderId = owner.get(t.id);
    const swap = t.swap.filter(([from]) => back.has(from));
    if (!orderId || orderId === u.keepId || orderId === u.dropId || !swap.length) continue;
    const items = (await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId))).map((i) => i.id);
    for (const [from, to] of swap) {
      await tx.update(orderPackages).set({ packageId: from }).where(and(eq(orderPackages.orderId, orderId), eq(orderPackages.packageId, to)));
      if (items.length) await tx.update(orderItemAllocations).set({ packageId: from }).where(and(inArray(orderItemAllocations.orderItemId, items), eq(orderItemAllocations.packageId, to)));
    }
    // 恢复以后又删掉了的
    const map = new Map(swap.map(([from, to]) => [to, from]));
    for (const r of await tx.select({ id: deletedShipments.id, v: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, eq(deletedShipments.orderId, orderId)))) await tx.update(deletedShipments).set({ payload: swapAll(r.v as Record<string, unknown[]>, map) }).where(eq(deletedShipments.id, r.id));
    await refreshOrderStatus(tx, orderId);
  }
}

/** 保留的单一直在看板上，最新动态只改写着状态、「已取消」的；写的是别的话，留着。 */
async function settleKeep(tx: AppDb, orderId: string, status: string, turned: boolean): Promise<void> {
  const [o] = await tx.select({ said: orders.latestSummary }).from(orders).where(eq(orders.id, orderId));
  const plain = PLAIN.includes(o!.said ?? "");
  const off = status === CANCELLED;
  // 前一张恢复时写成了整单「已取消」、这张恢复完又不是了的，或者反过来，也要改
  if (turned || (off ? plain : o!.said === CANCELLED)) await settleSummary(tx, orderId, status, (turned || off) && plain);
}

/** 重算之前：只记在状态上的取消（见 mailCancel.ts 的 onlyInStatus），保留的单合并前是就还是，不是就从头算。 */
async function keepStatus(tx: AppDb, orderId: string, dead: boolean): Promise<void> {
  const [o] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
  const [item] = await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId)).limit(1);
  const off = dead || (!item && (await cancelState(tx, orderId)).by !== null);
  if (off !== (o!.status === CANCELLED)) await tx.update(orders).set({ status: off ? CANCELLED : "待发货" }).where(eq(orders.id, orderId));
}

/** 保留的单合并前是不是已取消。v3.7.0 合的没记：看最近删除里它自己的包裹，都是已取消的就是。 */
async function keepWasCancelled(tx: AppDb, u: MergeUndo): Promise<boolean> {
  if (u.keepStatus != null) return /已取消|cancel/i.test(u.keepStatus);
  const rows = await tx.select({ v: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, eq(deletedShipments.orderId, u.keepId), eq(deletedShipments.orderDeleted, false)));
  const boxes = rows.flatMap((r) => (r.v as { packages?: Rows } | null)?.packages ?? []);
  return boxes.length > 0 && boxes.every((b) => b.stage === "cancelled");
}

/** 合着时来的确认信把金额改成了整单的，恢复时各退各的：几张加起来比整单少，说一声。人改过金额的不管。 */
async function shortOfWhole(tx: AppDb, u: MergeUndo): Promise<string[]> {
  const about = and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, u.keepId));
  const [merge] = await tx.select({ at: auditLogs.createdAt }).from(auditLogs).where(and(about, eq(auditLogs.action, "order.merge"), sql`${auditLogs.diff}->'dropIds' @> to_jsonb(${u.dropId}::text)`)).orderBy(desc(auditLogs.createdAt)).limit(1);
  if (!merge) return [];
  const [last] = await tx.select({ money: sql<MoneyMove>`${auditLogs.diff}->'money'` }).from(auditLogs).where(and(about, gt(auditLogs.createdAt, merge.at), sql`${auditLogs.diff}->'money' IS NOT NULL`)).orderBy(desc(auditLogs.createdAt)).limit(1);
  const [keep] = await tx.select().from(orders).where(eq(orders.id, u.keepId));
  if (!last?.money.now.amount || !keep || (await amountTyped(tx, keep.id))) return [];
  const ids = [...new Set([keep.id, u.dropId, ...(await sameNumberOrders(tx, keep)).map((o) => o.id)])];
  const list = (await tx.select({ amount: orders.amount, currency: orders.currency }).from(orders).where(inArray(orders.id, ids))).filter((o) => o.amount != null);
  const { amount, currency } = last.money.now;
  if (list.some((o) => o.currency !== currency)) return [];
  const [whole, sum] = [Number(amount), Number(list.reduce((n, o) => n + Number(o.amount), 0).toFixed(4))];
  if (sum >= whole) return [];
  const now = list.length ? `现在同一个订单号的几张加起来是 ${sum} ${currency}，少 ${Number((whole - sum).toFixed(4))} ${currency}，请核对金额` : "现在同一个订单号的几张都没有金额，请分别填上";
  return [`合着时来的确认信，整单是 ${whole} ${currency}；${now}`];
}

/** 每一处只在还是合并时改成的样子才退回去；后面别的单又改过的，把「原来是什么」交给它，等它恢复时再退。返回要告诉人的话。 */
async function moveBack(tx: AppDb, u: MergeUndo, others: Other[], since: Date, returned: Rows): Promise<string[]> {
  const seats = new Map<string, { packageId: string; seq: number }>();
  const kept = new Set<unknown>((await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, u.keepId))).map((i) => i.id));
  const missing: Moved[] = [];
  // 同一处可能先后改过两次，倒着退
  for (const m of [...u.moved].reverse()) {
    const table: PgTable = MOVED[m.t];
    const cols = getTableColumns(table) as Record<string, PgColumn>;
    const [row] = (await tx.select().from(table).where(eq(cols.id!, m.id))) as Record<string, unknown>[];
    if (m.t === "stockUnits") {
      // 对账会给件换行（同名的几行），只要还在保留的单上就搬回去；随件数改少去掉了的，下面放回来
      if (!row) missing.push(m);
      else if (kept.has(row.orderItemId)) await tx.update(stockUnits).set(m.from).where(eq(stockUnits.id, m.id));
      continue;
    }
    if (!row || row[m.own] !== m.to[m.own]) continue;
    if (seats.has(m.id)) row.seq = seats.get(m.id)!.seq;
    const later = others.flatMap((o) => o.undo.moved.filter((x) => x.t === m.t && x.id === m.id && (x.n ?? 0) > (m.n ?? 0)).map((x) => ({ o, x }))).sort((a, b) => a.x.n! - b.x.n!);
    const set: Record<string, unknown> = {};
    // 这一行要跟着这张单走：后面别的单在它身上改的也一起退掉
    const leaving = m.from[m.own] !== m.to[m.own];
    if (leaving) {
      for (const k of new Set(later.flatMap((l) => Object.keys(l.x.to)))) {
        const edits = later.filter((l) => k in l.x.to);
        if (k === m.own || plain(row[k]) !== plain(edits.at(-1)!.x.to[k])) continue;
        row[k] = asColumn(cols[k]!, edits[0]!.x.from[k]);
        set[k] = row[k];
      }
      for (const l of later) {
        l.o.undo.moved = l.o.undo.moved.filter((x) => x !== l.x);
        l.o.dirty = true;
      }
    }
    for (const k of Object.keys(m.to)) {
      const next = m.n && !leaving && k !== m.own ? later.find((l) => k in l.x.to) : undefined;
      if (next) {
        next.x.from[k] = m.from[k] ?? null;
        next.o.dirty = true;
      } else if (plain(row[k]) === plain(m.to[k])) set[k] = asColumn(cols[k]!, m.from[k]);
    }
    if (m.t === "packageLegs" && ("seq" in set || set.packageId !== row.packageId)) {
      // 第几段不能撞：先都挪开，最后一起坐回去
      seats.set(m.id, { packageId: (set.packageId ?? row.packageId) as string, seq: (set.seq ?? row.seq) as number });
      set.seq = -1000 - [...seats.keys()].indexOf(m.id);
      set.packageId ??= row.packageId;
    }
    if (Object.keys(set).length) await tx.update(table).set(set).where(eq(cols.id!, m.id));
  }
  for (const [id, s] of seats) {
    const taken = new Set((await tx.select({ seq: packageLegs.seq }).from(packageLegs).where(eq(packageLegs.packageId, s.packageId))).map((l) => l.seq));
    await tx.update(packageLegs).set({ seq: taken.has(s.seq) ? Math.max(...taken, 0) + 1 : s.seq }).where(eq(packageLegs.id, id));
  }
  const notes = await unitsBack(tx, u, others, since, missing);
  const alive = new Set((await tx.select({ id: packages.id }).from(packages).where(inArray(packages.id, [...u.units.map((x) => x.set.packageId).filter((x): x is string => typeof x === "string"), u.keepId]))).map((r) => r.id));
  const cols = getTableColumns(stockUnits) as Record<string, PgColumn>;
  // 和它一起合的、比它后合的，件记的是它还在时候的样子：它走了，改记它合进来之前的，那次顶掉的件也是。
  // 保留的单自己的件，跟着它才回来的，它们没见过，也记上
  const mine = new Set((await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, u.keepId))).map((i) => i.id));
  const came = (returned as { id: string; orderItemId: string; packageId: Plain; receivedAt: Plain }[]).filter((r) => mine.has(r.orderItemId))
    .map((r) => ({ id: r.id, o: u.keepId, set: { packageId: r.packageId, ...(r.receivedAt ? { receivedAt: r.receivedAt } : {}) } }));
  const before = new Map([...u.units, ...came].map((x) => [x.id, x]));
  for (const o of others) {
    if (o.at < since) continue;
    o.undo.units = [...new Map([...o.undo.units.map((x) => [x.id, x] as const), ...before]).values()];
    o.undo.replaced = o.undo.replaced.map((r) => (before.has(String(r.id)) ? { ...r, receivedAt: null, ...before.get(String(r.id))!.set } : r));
    o.dirty = true;
  }
  for (const x of u.units) {
    const { packageId: box, ...rest } = x.set;
    const set = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, asColumn(cols[k]!, v)]));
    // 合着时件可能换过包裹：坐回原来那个，对账才不会把别的件算成到手。原来的包裹还没回来就先不动
    const back = box == null || alive.has(String(box));
    // 合并前还没到手的，在别的包裹里得来的到手日期不带回去，不然会记错哪天到的
    if (x.set.surplus) Object.assign(set, { packageId: back ? box : null, receivedAt: set.receivedAt ?? null });
    else if (back && (x.o === u.dropId || x.o === u.keepId)) {
      set.packageId = box;
      if (box != null) set.receivedAt ??= sql`CASE WHEN ${stockUnits.packageId} = ${box} THEN ${stockUnits.receivedAt} END`;
    }
    if (!Object.keys(set).length) continue;
    await tx.update(stockUnits).set(set).where(eq(stockUnits.id, x.id));
  }
  return notes;
}

/** v3.7.0 合的没记每一段是因为并哪个包裹挪的，分几次恢复会差一位：都恢复了，把空出来的位子补上。 */
async function closeGaps(tx: AppDb, u: MergeUndo): Promise<void> {
  const ids = [...new Set(u.swap.flatMap((pair) => pair.filter((id) => id != null)))];
  if (!ids.length) return;
  const legs = await tx.select({ id: packageLegs.id, packageId: packageLegs.packageId, seq: packageLegs.seq }).from(packageLegs).where(inArray(packageLegs.packageId, ids)).orderBy(packageLegs.packageId, packageLegs.seq);
  const next = new Map<string, number>();
  for (const l of legs) {
    const seq = (next.get(l.packageId) ?? 0) + 1;
    next.set(l.packageId, seq);
    if (seq < l.seq) await tx.update(packageLegs).set({ seq }).where(eq(packageLegs.id, l.id));
  }
}

/** 一封信、一条核实项可能同时记着几张单：从这张之前的样子起，把还合着的那几张重新换一遍。合并后又处理过的不动。 */
async function swapBack(tx: AppDb, u: MergeUndo, others: Other[]): Promise<void> {
  for (const s of u.texts) {
    const later = others.flatMap((o) => o.undo.texts.filter((x) => x.t === s.t && x.id === s.id && x.col === s.col && x.n > s.n).map((x) => ({ o, x }))).sort((a, b) => a.x.n - b.x.n);
    const was = later.at(-1)?.x.after ?? s.after;
    let now = s.before;
    for (const { o, x } of later) {
      x.before = now;
      x.after = now = swapIds(now, new Map(o.undo.swap));
      o.dirty = true;
    }
    const table = s.t === "source" ? sourceRecords : reviewItems;
    const col = (getTableColumns(table) as Record<string, PgColumn>)[s.col]!;
    const [row] = await tx.select({ v: col }).from(table).where(eq(table.id, s.id));
    if (!row) continue;
    const next = plain(row.v) === plain(was) ? now : s.t === "source" ? undoKeys(row.v, was, now) : row.v;
    if (plain(next) !== plain(row.v)) await tx.update(table).set({ [s.col]: next } as never).where(eq(table.id, s.id));
  }
}

/** 合着时信上又添了记号（读过金额、转运费处理过）：没再变过的那几样照样退，添的留着。 */
function undoKeys(v: unknown, was: unknown, now: unknown): unknown {
  const [cur, a, b] = [v, was, now].map((x) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null));
  if (!cur || !a || !b) return v;
  return { ...cur, ...Object.fromEntries(Object.keys(a).filter((k) => k in b && plain(cur[k]) === plain(a[k])).map((k) => [k, b[k]])) };
}

type Rows = Record<string, unknown>[];
/** 最近删除里的包裹，单号是哪张单的。只看这几张单。 */
async function trashedTracking(tx: AppDb, orderIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const links = sql`${deletedShipments.payload}->'orderPackages'`;
  const rows = await tx.select({ v: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, or(...orderIds.map((orderId) => sql`${links} @> ${JSON.stringify([{ orderId }])}::jsonb`))));
  const out = new Map<string, Set<string>>();
  for (const { v } of rows) {
    const p = v as { orderPackages: Rows; packages?: Rows; packageLegs?: Rows };
    for (const box of [...(p.packages ?? []).map((x) => ({ id: x.id, no: x.trackingNo })), ...(p.packageLegs ?? []).map((x) => ({ id: x.packageId, no: x.trackingNo }))]) {
      const no = trackingText(box.no);
      for (const l of p.orderPackages) if (no && l.packageId === box.id) out.set(no, (out.get(no) ?? new Set()).add(String(l.orderId)));
    }
  }
  return out;
}

/**
 * 合着时来的信记在保留的单上。信里的单号是搬回去的包裹的，跟着包裹走，不然「按邮件核对」会让保留的单多记一件。
 * 确认信写的是整单：同号的又有几张了，就和没合过时收到的一样，不算在哪一张上；只有一张能收的归那一张。
 * 包裹还在最近删除里的、合着时永久删除了的也算。没写单号的、两张单都有这个单号的，不动。
 */
async function mailsBack(tx: AppDb, u: MergeUndo, others: readonly Other[]): Promise<void> {
  const known = new Set([...u.mails, ...[u, ...others.map((o) => o.undo)].flatMap((x) => x.texts.map((t) => t.id))]);
  const at = (k: string) => sql`${sourceRecords.processResult}->>${k} = ${u.keepId}`;
  const fresh = (await tx.select({ id: sourceRecords.id, v: sourceRecords.processResult }).from(sourceRecords).where(or(at("orderId"), at("arrivalOrderId")))).filter((r) => !known.has(r.id));
  if (!fresh.length) return;
  const [mails, owners, trashed] = [await storedMails(tx, fresh.map((r) => r.id)), await trackingOwners(tx), await trashedTracking(tx, [u.keepId, u.dropId])];
  const [keep] = await tx.select({ platform: orders.platform, orderNo: orders.orderNo }).from(orders).where(eq(orders.id, u.keepId));
  const sameNo = keep ? (await sameNumberOrders(tx, keep)).map((o) => o.id) : [];
  for (const r of fresh) {
    const mail = mails.get(r.id);
    if (mail?.confirmed && sameNo.length && mail.orderKey === orderNoKey(keep!.orderNo)) {
      const { orderId, matchReason: _, ...rest } = r.v as Record<string, unknown>;
      if (orderId !== u.keepId) continue;
      const next = sameNo.length > 1 ? { ...rest, action: "order_known", orderIds: sameNo } : { ...(r.v as object), orderId: sameNo[0] };
      await tx.update(sourceRecords).set({ processResult: next }).where(eq(sourceRecords.id, r.id));
      continue;
    }
    const no = trackingText(mail?.trackingNo);
    const has = new Set([...(owners.get(no) ?? []).map((o) => o.orderId), ...(trashed.get(no) ?? []), ...(u.lost?.includes(no) ? [u.dropId] : [])]);
    if (!has.has(u.dropId) || has.has(u.keepId)) continue;
    await tx.update(sourceRecords).set({ processResult: swapIds(r.v, new Map([[u.keepId, u.dropId]])) }).where(eq(sourceRecords.id, r.id));
  }
}
