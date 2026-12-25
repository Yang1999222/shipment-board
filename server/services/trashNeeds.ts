/**
 * 最近删除：一条恢复之前要等哪几条。恢复（trash.ts）照它排先后、说清先恢复哪一单。
 *
 * 要等的，是手里拿着它要用的东西的那几条，没回来就不能恢复：
 * - 它的订单；
 * - 它挂的包裹：和别的单共用的，跟着后删的那一单存着；
 * - 合掉的单：合并到的那一单，后来又合进同一单、动过它东西的那几张（later），以及合并时搬走、后来又跟着别的一起删掉的东西。
 * 一起恢复时才排个先后、不拦的：
 * - 保留的单合并后删掉的包裹，排在合掉的单前面，状态和件数才算得对；
 * - 合掉的单更早删过的包裹，排在它后面：合并时换了主人，它回来了才知道还给谁；
 * - 合并把保留的单改成了同一个合并键的，等合掉的单把它还回去。
 */
import { and, eq, gte, inArray, ne, or, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, deletedShipments, orderPackages } from "../db/schema.ts";
import { stillMerged, type MergeUndo } from "./orders/unmerge.ts";
import type { Payload } from "./trash.ts";
import { inTrash } from "./trashState.ts";

export type TrashRow = typeof deletedShipments.$inferSelect;
type Exec = Pick<AppDb, "select">;
type Rows = Record<string, unknown>[];

const payloadOf = (r: Pick<TrashRow, "payload"> | undefined) => (r?.payload ?? {}) as Payload;
/** 这一条是被合掉的单：合到了哪一张、怎么搬回去。 */
export const undoOf = (r: Pick<TrashRow, "payload"> | undefined): MergeUndo | undefined => payloadOf(r).merged?.[0];

/** r 是后来又合进同一单的，现在还合着：恢复过、分出来又删掉的不算。 */
export const mergedLater = (undo: MergeUndo, r: Pick<TrashRow, "orderId" | "payload">): boolean => undo.later.includes(r.orderId) && undoOf(r)?.keepId === undo.keepId;

/** 这一条里存着哪些行。合掉的单自己的商品不算：搬到保留的单上了，这里只是留了一份底。 */
function idsIn(p: Payload): Set<string> {
  const { merged, seats: _seats, over: _over, ...tables } = p;
  const away = new Set(merged?.[0]?.moved.flatMap((m) => (m.t === "orderItems" ? [m.id] : [])));
  tables.orderItems = tables.orderItems?.filter((i) => !away.has(String(i.id)));
  return new Set(Object.values(tables).flatMap((rows) => (rows ?? []).flatMap((r) => (r.id ? [String(r.id)] : []))));
}

/** 它挂着、自己又没存着的包裹。 */
export function boxesWanted(p: Payload): string[] {
  const own = new Set((p.packages ?? []).map((r) => String(r.id)));
  const rows = [...(p.orderPackages ?? []), ...(p.orderItemAllocations ?? []), ...(p.mediaImages ?? [])];
  return [...new Set(rows.flatMap((r) => (r.packageId ? [String(r.packageId)] : [])))].filter((id) => !own.has(id));
}

/** 合并时从它这里搬走的行。 */
export const movedAway = (undo: MergeUndo): string[] => [...new Set(undo.moved.map((m) => m.id))];

const keyOf = (r: TrashRow): unknown => payloadOf(r).orders?.[0]?.mergeKey;

/** 按谁等谁排好。只排先后的和必须等的冲突，就不算；必须等的互相等、排不出来，按传进来的顺序。 */
export function inRestoreOrder(rows: readonly TrashRow[]): TrashRow[] {
  const held = new Map(rows.map((r) => [r, idsIn(payloadOf(r))]));
  const waits = new Map(rows.map((r) => [r, new Set<TrashRow>()]));
  const prefer: [TrashRow, TrashRow][] = [];
  for (const r of rows) {
    const undo = undoOf(r);
    const boxes = boxesWanted(payloadOf(r));
    const moved = undo ? movedAway(undo) : [];
    const key = r.orderDeleted ? keyOf(r) : null;
    for (const s of rows) {
      if (s === r) continue;
      const has = held.get(s)!;
      const other = undoOf(s);
      const must = s.orderDeleted && s.orderId === (undo ? undo.keepId : r.orderId)
        || boxes.some((id) => has.has(id))
        || undo && (mergedLater(undo, s) || (other?.keepId !== undo.keepId && moved.some((id) => has.has(id))));
      if (must) waits.get(r)!.add(s);
      else if (
        undo && s.orderId === undo.keepId && !undo.trash.some((t) => t.id === s.id)
        || other?.trash.some((t) => t.id === r.id)
        || key && other && other.keepId !== r.orderId && other.keepId !== undo?.keepId && other.filled.some((x) => x.f === "mergeKey" && x.to === key)
      ) prefer.push([r, s]);
    }
  }
  /** a 要不要等 b，隔几条也算 */
  const reaches = (a: TrashRow, b: TrashRow, seen = new Set<TrashRow>()): boolean => a === b || (!seen.has(a) && Boolean(seen.add(a)) && [...waits.get(a)!].some((x) => reaches(x, b, seen)));
  for (const [r, s] of prefer) if (!reaches(s, r)) waits.get(r)!.add(s);

  const out = new Set<TrashRow>();
  const open = new Set<TrashRow>();
  const visit = (r: TrashRow) => {
    if (out.has(r) || open.has(r)) return;
    open.add(r);
    waits.get(r)!.forEach(visit);
    out.add(r);
  };
  rows.forEach(visit);
  return [...out];
}

/** 这几样东西存在最近删除的哪一条里。`besides`：不算这一条；`keepId`：也不算合进这一单的那些（它们自己会交接）。 */
export async function holderOf(tx: Exec, ids: readonly string[], besides: string, keepId?: string): Promise<{ title: string; trackingNo: string | null } | undefined> {
  if (!ids.length) return undefined;
  const has = sql`EXISTS (SELECT 1 FROM jsonb_path_query(${deletedShipments.payload}, '$.*[*].id') x WHERE ${inArray(sql`x #>> '{}'`, [...ids])})`;
  const rows = await tx.select().from(deletedShipments).where(and(inTrash, ne(deletedShipments.id, besides), has, keepId ? sql`coalesce(${deletedShipments.payload}->'merged'->0->>'keepId', '') <> ${keepId}` : undefined));
  return rows.find((r) => {
    const held = idsIn(payloadOf(r));
    return ids.some((id) => held.has(id));
  });
}

/**
 * 合掉的单带来的包裹，合并后从保留的单上删掉了、还在最近删除里：那一条从此归合掉的单，以后恢复挂回它，不挂到保留的单上。
 * 合并前就从保留的单上拿走的，是保留的单自己的，不交。里面还有合并时并进去的别的东西（费用、轨迹）的不交，要先恢复那一条。返回交接了哪些包裹，和里面从它这里搬走的行。
 */
export async function handOverBoxes(tx: AppDb, r: TrashRow, undo: MergeUndo, payload: Payload): Promise<{ boxes: Map<string, string | null>; rows: Set<string> }> {
  const out = { boxes: new Map<string, string | null>(), rows: new Set<string>() };
  const mine = (id: unknown) => (payload.orderPackages ?? []).filter((l) => l.orderId === r.orderId && l.packageId === id);
  const brought = undo.added.packages.filter((id) => mine(id).length);
  if (!undo.added.packages.length) return out;
  const others = await stillMerged(tx, undo);
  await leaveKeep(tx, r, undo, undo.added.packages.filter((id) => !mine(id).length && !others.some((o) => o.undo.added.packages.includes(id))));
  if (!brought.length) return out;
  for (const t of await tx.select().from(deletedShipments).where(and(inTrash, eq(deletedShipments.orderId, undo.keepId), eq(deletedShipments.orderDeleted, false), inArray(deletedShipments.packageId, brought), gte(deletedShipments.deletedAt, r.deletedAt)))) {
    const box = t.packageId!;
    const p = payloadOf(t);
    const held = idsIn(p);
    const edits = undo.moved.filter((m) => held.has(m.id)).reverse();
    if (edits.some((m) => m.t !== "mediaImages")) continue;
    // 还合着的别的单也带来过这个包裹：保留的单那一份留着
    const shared = others.some((o) => o.undo.added.packages.includes(box));
    const added = new Set(undo.added.allocations.map((a) => a.join("|")));
    const next: Payload = {
      ...p,
      orderPackages: [...(p.orderPackages ?? []).filter((l) => shared || l.orderId !== undo.keepId), ...mine(box)],
      orderItemAllocations: [...(p.orderItemAllocations ?? []).filter((a) => !added.has(`${a.orderItemId}|${a.packageId}`)), ...(payload.orderItemAllocations ?? []).filter((a) => a.packageId === box)],
      mediaImages: edits.reduce<Rows>((rows, m) => rows.map((x) => (x.id === m.id ? { ...x, ...m.from } : x)), p.mediaImages ?? []),
    };
    await tx.update(deletedShipments).set({ orderId: shared ? undo.keepId : r.orderId, payload: next as Record<string, unknown[]> }).where(eq(deletedShipments.id, t.id));
    out.boxes.set(box, t.trackingNo);
    for (const m of edits) out.rows.add(m.id);
  }
  return out;
}

/** 这几个包裹是它自己的并进去的那个，主人已经先恢复了、交接过；带来过它们的到这一张就都走了：最近删除里的不再挂回保留的单。 */
async function leaveKeep(tx: AppDb, r: TrashRow, undo: MergeUndo, boxes: string[]): Promise<void> {
  if (!boxes.length) return;
  const added = new Set(undo.added.allocations.map((a) => a.join("|")));
  for (const t of await tx.select().from(deletedShipments).where(and(inTrash, eq(deletedShipments.orderId, undo.keepId), eq(deletedShipments.orderDeleted, false), inArray(deletedShipments.packageId, boxes)))) {
    const p = payloadOf(t);
    const links = (p.orderPackages ?? []).filter((l) => l.orderId !== undo.keepId);
    if (!links.length) continue;
    const next: Payload = { ...p, orderPackages: links, orderItemAllocations: (p.orderItemAllocations ?? []).filter((a) => t.deletedAt < r.deletedAt || !added.has(`${a.orderItemId}|${a.packageId}`)) };
    await tx.update(deletedShipments).set({ orderId: String(links[0]!.orderId), payload: next as Record<string, unknown[]> }).where(eq(deletedShipments.id, t.id));
  }
}

/**
 * 保留的单已经没了（退回旧版时在那边永久删除的）：恢复资料里它自己的商品、件、包裹没有主人了，不放回去。
 * 商品没了，它的件、件的流水、分配也跟着去掉；包裹没有单子要了，它的段、轨迹、费用也一样。
 */
export function withoutKeep(p: Payload, keepId: string): Payload {
  const links = (p.orderPackages ?? []).filter((l) => l.orderId !== keepId);
  const linked = new Set(links.map((l) => String(l.packageId)));
  const gone = new Set([keepId, ...(p.packages ?? []).map((x) => String(x.id)).filter((id) => !linked.has(id))]);
  const lose = (rows: Rows | undefined, col: string) => {
    for (const r of rows ?? []) if (gone.has(String(r[col]))) gone.add(String(r.id));
  };
  lose(p.orderItems, "orderId");
  lose(p.stockUnits, "orderItemId");
  // 包裹没了，件和图片还在：只是不在那个包裹里了，放回去时会空着
  const owners = ["id", "orderId", "stockUnitId", "objectId", "scopeId"];
  const { merged, seats: _seats, over: _over, ...tables } = p;
  const out = Object.fromEntries(Object.entries(tables).map(([t, rows]) => {
    const cols = t === "mediaImages" ? owners : t === "stockUnits" ? [...owners, "orderItemId"] : [...owners, "orderItemId", "packageId"];
    return [t, (rows ?? []).filter((r) => !cols.some((c) => gone.has(String(r[c]))))];
  }));
  return { ...out, ...(merged ? { merged } : {}) };
}

/** 这张单合并过：合进过别的，或者别的合进过它。 */
export async function wasMerged(tx: Exec, orderId: string): Promise<boolean> {
  const [hit] = await tx.select({ id: auditLogs.id }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, "order.merge"), or(eq(auditLogs.objectId, orderId), sql`${auditLogs.diff}->'dropIds' ? ${orderId}`)))
    .limit(1);
  return Boolean(hit);
}

/** 它的包裹里有哪个也装着合并过的单：合并、拆开时跟着重算过状态。 */
export async function sharesMerged(tx: Exec, orderId: string): Promise<boolean> {
  const mine = tx.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, orderId));
  for (const o of await tx.select({ id: orderPackages.orderId }).from(orderPackages).where(inArray(orderPackages.packageId, mine)).groupBy(orderPackages.orderId)) if (await wasMerged(tx, o.id)) return true;
  return false;
}

/** 合并把它的合并键改成了 `key`：原来是什么（原来没有是 null）。没改过的是 undefined。 */
export async function keyBeforeMerge(tx: Exec, orderId: string, key: string): Promise<string | null | undefined> {
  const rows = await tx.select({ payload: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, sql`${deletedShipments.payload}->'merged'->0->>'keepId' = ${orderId}`));
  const hit = rows.flatMap((r) => undoOf(r)?.filled ?? []).find((x) => x.f === "mergeKey" && x.to === key);
  return hit && (typeof hit.from === "string" ? hit.from : null);
}
