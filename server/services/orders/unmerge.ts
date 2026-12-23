/**
 * 从「最近删除」恢复一张被合掉的单时，把合并搬走的东西搬回去（trash.ts 的恢复调它）。
 * 只搬还在保留那张单上的；合并之后又被人改过、挪走的不动。
 */
import { and, eq, getTableColumns, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { AppDb } from "../../db/client.ts";
import {
  costEntries, deletedShipments, events, importBatchItems, mediaImages, notionMirrors, orderCategories, orderItemAllocations, orderItems, orderPackages, orders, orderTags, packageForwarding, packageInbound, reviewItems, sourceRecords, stockUnits, tasks,
} from "../../db/schema.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { refreshOrderStatus } from "./lifecycle.ts";

const MOVED = { orderItems, stockUnits, tasks, events, mediaImages, costEntries, notionMirrors, importBatchItems } as const satisfies Record<string, PgTable>;
export type MovedTable = keyof typeof MOVED;
type Plain = string | number | boolean | null;

export type MergeUndo = {
  keepId: string;
  dropId: string;
  /** 换了主人的行。own = 记主人的那一列：现在还等于 to 才搬回去 */
  moved: { t: MovedTable; id: string; own: string; from: Record<string, Plain>; to: Record<string, Plain> }[];
  /** 保留的单上改过的字段；现在还等于 to 才改回去 */
  filled: { f: string; from: unknown; to: unknown }[];
  /** 合并时给保留的单新加的 */
  added: { packages: string[]; tags: string[]; category: string | null; allocations: [itemId: string, packageId: string][]; forwarding: string[]; inbound: string[] };
  /** 编号换成了哪个：[原来的, 现在的] */
  swap: [string, string][];
  sources: { id: string; before: unknown; after: unknown }[];
  reviews: { id: string; candidates: unknown; resolution: unknown }[];
  trash: string[];
};

export const emptyUndo = (keepId: string, dropId: string): MergeUndo => ({
  keepId, dropId, moved: [], filled: [], added: { packages: [], tags: [], category: null, allocations: [], forwarding: [], inbound: [] }, swap: [], sources: [], reviews: [], trash: [],
});

/** JSON 里整个等于某个编号的文字换成另一个；换完重复的去掉。 */
export function swapIds(v: unknown, map: ReadonlyMap<string, string>): unknown {
  if (typeof v === "string") return map.get(v) ?? v;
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

const plain = (v: unknown) => JSON.stringify(v instanceof Date ? v.toISOString() : (v ?? null));

/** 放回原来的行之前：保留的单补上的字段、新加的关联先退掉。 */
export async function beforeUnmerge(tx: AppDb, u: MergeUndo): Promise<void> {
  const [keep] = await tx.select().from(orders).where(eq(orders.id, u.keepId)).for("update");
  if (!keep) return;
  const cols = getTableColumns(orders) as Record<string, PgColumn>;
  const back: Record<string, unknown> = {};
  for (const { f, from, to } of u.filled) {
    if (!cols[f] || plain(keep[f as keyof typeof keep]) !== plain(to)) continue;
    back[f] = typeof from === "string" && cols[f].getSQLType().startsWith("timestamp") ? new Date(from) : from;
  }
  await tx.update(orders).set({ ...back, rowVersion: keep.rowVersion + 1, updatedAt: new Date() }).where(eq(orders.id, u.keepId));
  // 还合着的别的单也带来过同一个包裹、标签的，留着
  const others = await tx.select({ merged: sql<MergeUndo[] | null>`${deletedShipments.payload}->'merged'` }).from(deletedShipments)
    .where(and(eq(deletedShipments.state, "trash"), ne(deletedShipments.orderId, u.dropId), sql`${deletedShipments.payload}->'merged'->0->>'keepId' = ${u.keepId}`));
  const still = (k: "packages" | "tags") => new Set(others.flatMap((o) => o.merged?.[0]?.added[k] ?? []));
  const { added } = u;
  const boxes = added.packages.filter((id) => !still("packages").has(id));
  const labels = added.tags.filter((id) => !still("tags").has(id));
  if (boxes.length) await tx.delete(orderPackages).where(and(eq(orderPackages.orderId, u.keepId), inArray(orderPackages.packageId, boxes)));
  if (labels.length) await tx.delete(orderTags).where(and(eq(orderTags.orderId, u.keepId), inArray(orderTags.tagId, labels)));
  if (added.category) await tx.delete(orderCategories).where(and(eq(orderCategories.orderId, u.keepId), eq(orderCategories.categoryId, added.category)));
  for (const [itemId, packageId] of added.allocations) await tx.delete(orderItemAllocations).where(and(eq(orderItemAllocations.orderItemId, itemId), eq(orderItemAllocations.packageId, packageId)));
  if (added.forwarding.length) await tx.delete(packageForwarding).where(inArray(packageForwarding.packageId, added.forwarding));
  if (added.inbound.length) await tx.delete(packageInbound).where(inArray(packageInbound.packageId, added.inbound));
}

/** 原来的行放回去之后：搬走的东西搬回来。 */
export async function afterUnmerge(tx: AppDb, u: MergeUndo): Promise<void> {
  for (const m of u.moved) {
    const table: PgTable = MOVED[m.t];
    const cols = getTableColumns(table) as Record<string, PgColumn>;
    const [row] = (await tx.select().from(table).where(eq(cols.id!, m.id))) as Record<string, unknown>[];
    if (!row || row[m.own] !== m.to[m.own]) continue;
    const set = Object.fromEntries(Object.keys(m.to).filter((k) => plain(row[k]) === plain(m.to[k])).map((k) => [k, m.from[k] ?? null]));
    await tx.update(table).set(set).where(eq(cols.id!, m.id));
  }
  // 一封信可能同时记着两张单，换回去会认不清，所以存了原样；合并后又处理过的不动
  for (const s of u.sources) {
    const [r] = await tx.select({ v: sourceRecords.processResult }).from(sourceRecords).where(eq(sourceRecords.id, s.id));
    if (r && plain(r.v) === plain(s.after)) await tx.update(sourceRecords).set({ processResult: s.before }).where(eq(sourceRecords.id, s.id));
  }
  for (const r of u.reviews) {
    const set: { candidates: unknown; resolution?: unknown } = { candidates: r.candidates };
    if (r.resolution != null) set.resolution = r.resolution;
    await tx.update(reviewItems).set(set).where(eq(reviewItems.id, r.id));
  }
  if (u.trash.length) {
    const back = new Map(u.swap.map(([from, to]) => [to, from]));
    const where: SQL | undefined = and(inArray(deletedShipments.id, u.trash), eq(deletedShipments.orderId, u.keepId));
    for (const r of await tx.select({ id: deletedShipments.id, v: deletedShipments.payload }).from(deletedShipments).where(where)) {
      await tx.update(deletedShipments).set({ orderId: u.dropId, payload: swapIds(r.v, back) as Record<string, unknown[]> }).where(eq(deletedShipments.id, r.id));
    }
  }
  for (const id of [u.keepId, u.dropId]) {
    await refreshOrderStatus(tx, id);
    await enqueueNotionMirrorJob(tx, id);
  }
}
