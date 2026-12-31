/**
 * 合掉的单被永久删除（人点的、到期的）：它回不来了，带来的东西从此算保留的单自己的。
 *
 * 还合着的别的单，恢复资料是按「它也还在」记的，恢复时会把两张都带来过的包裹、标签一起拿走。这里改成按「已经归了保留的单」来记：
 * - 它碰过的包裹定在保留的单上。本来是别的单自己的，那张恢复后两张单共用这个包裹，物流、费用两边都看得到。
 * - 保留的单原来那个并掉的包裹不再放回来，不然同一个单号会有两个。它上面没算的费用见 mergeFees.ts 的 settleFees。
 * - 它那个已取消的包裹没带过来、费用挂在别的单带来的包裹上的：那张拆走时，这笔留给保留的单。
 * - 来信记录、核实项里它的编号换成保留的单。
 * 先合的那张要靠后合的恢复时（later），后合的不能单独永久删除，见 trash.ts 的 purgeTrash。
 */
import { eq, inArray } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { deletedShipments, packages } from "../../db/schema.ts";
import type { Payload } from "../trash.ts";
import { CANCELLED } from "./mailCancel.ts";
import { settleFees } from "./mergeFees.ts";
import { trackingText } from "./queries.ts";
import { leavingItems, stillMerged, swapIds, type MergeUndo, type Moved } from "./unmerge.ts";

type Rows = Record<string, unknown>[];

/** 合掉的单带来的包裹，合着时从保留的单上删掉、又永久删除了：把单号记在它的恢复资料里，恢复它时信才知道跟谁走。 */
export async function rememberLost(tx: AppDb, keepId: string, packageId: string, payload: Payload, purging: ReadonlySet<string>): Promise<void> {
  const nos = [...(payload.packages ?? []), ...(payload.packageLegs ?? [])].map((r) => trackingText(r.trackingNo)).filter(Boolean);
  if (!nos.length) return;
  for (const o of await stillMerged(tx, { keepId, dropId: keepId })) {
    if (purging.has(o.id) || !o.undo.added.packages.includes(packageId)) continue;
    o.undo.lost = [...new Set([...(o.undo.lost ?? []), ...nos])];
    await tx.update(deletedShipments).set({ payload: o.payload as Record<string, unknown[]> }).where(eq(deletedShipments.id, o.id));
  }
}
const OF_PACKAGE = ["packageLegs", "packageForwarding", "packageInbound"] as const;

/** purging：这次一起永久删除的，不用管。 */
export async function settleMerge(tx: AppDb, gone: MergeUndo, payload: Payload, purging: ReadonlySet<string>): Promise<void> {
  const others = (await stillMerged(tx, gone)).filter((o) => !purging.has(o.id));
  settleFees(gone, payload, others);
  // 商品照的是它、它又没取消：保留的单从此就是它，别的单恢复了也不变回「已取消」
  const status = String(payload.orders?.[0]?.status ?? CANCELLED);
  const alive = status !== CANCELLED && gone.moved.some((m) => m.t === "orderItems" && m.from.orderId === gone.dropId);
  for (const o of others) {
    const rest = o.payload as Payload;
    const { undo } = o;
    settlePackages(gone, undo, rest);
    keepHosted(gone, undo, rest);
    await settleTwins(tx, gone, rest);
    // 它把自己包裹里的货分在这张的商品上的：商品拆走时，这几条不带走
    const leaving = leavingItems(undo);
    undo.added.allocations.push(...gone.added.allocations.filter(([item]) => leaving.has(item)));
    undo.added.tags = undo.added.tags.filter((id) => !payload.orderTags?.some((t) => t.tagId === id));
    settleTexts(gone, undo);
    // 它的信也算保留的单自己的了，这张恢复时别当成合着时来的
    undo.mails.push(...gone.texts.flatMap((t) => (t.t === "source" ? [t.id] : [])));
    // 它带来的件，合并前到没到手只有它这里记着
    undo.units.push(...gone.units.filter((x) => x.o === gone.dropId && !undo.units.some((y) => y.id === x.id)));
    settleFields(undo, payload.orders?.[0] ?? {});
    if (alive && undo.keepStatus) undo.keepStatus = status;
    undo.moved = undo.moved.map((m) => withLaterEdits(m, gone.moved));
    // 和别的单一样、当时没留的轨迹：那张单恢复后把自己的拿走，保留的单还要有一条
    const swap = new Map(gone.swap);
    const at = (e: Record<string, unknown>, other: string | null) => (e.objectType === "order" ? gone.keepId : (swap.get(String(e.objectId)) ?? other));
    const left = [...(payload.events ?? []).map((e) => ({ ...e, objectId: at(e, null) })), ...gone.lastEvents.map((e) => ({ ...e, objectId: at(e, String(e.objectId)) }))];
    undo.lastEvents.push(...left.filter((e) => e.objectId).map((e) => ({ ...e, packageLegId: null })));
    await tx.update(deletedShipments).set({ payload: rest as Record<string, unknown[]> }).where(eq(deletedShipments.id, o.id));
  }
}

function settlePackages(gone: MergeUndo, undo: MergeUndo, rest: Payload): void {
  const { keepId } = gone;
  const settled = new Set(gone.added.packages);
  const { added } = undo;
  for (const k of ["packages", "forwarding", "inbound"] as const) added[k] = added[k].filter((id) => !settled.has(id));

  // 保留的单原来那个包裹 → 并进了哪个
  const into = new Map(undo.swap);
  const own = new Map((rest.orderPackages ?? []).flatMap((l) => {
    const to = l.orderId === keepId ? into.get(String(l.packageId)) : null;
    return to && settled.has(to) ? [[String(l.packageId), to] as const] : [];
  }));
  if (!own.size) return;
  const swap = (rows: Rows | undefined, col: string) => rows?.map((r) => (own.has(String(r[col])) ? { ...r, [col]: own.get(String(r[col])) } : r));
  const drop = (rows: Rows | undefined, col: string) => rows?.filter((r) => !own.has(String(r[col])));
  rest.packages = drop(rest.packages, "id");
  for (const k of OF_PACKAGE) rest[k] = drop(rest[k], "packageId");
  // 两张单本来就共用那个包裹的，恢复的那张跟着挂到并进去的那个上
  rest.orderPackages = swap(rest.orderPackages?.filter((l) => l.orderId !== keepId || !own.has(String(l.packageId))), "packageId");
  rest.orderItemAllocations = swap(rest.orderItemAllocations, "packageId");
  rest.stockUnits = swap(rest.stockUnits, "packageId");
  undo.lastEvents.push(...(rest.events ?? []).filter((e) => own.has(String(e.objectId))).map((e) => ({ ...e, objectId: own.get(String(e.objectId)), packageLegId: null })));
  rest.events = drop(rest.events, "objectId");
  for (const u of undo.units) if (own.has(String(u.set.packageId))) u.set.packageId = own.get(String(u.set.packageId))!;
  for (const t of undo.trash) t.swap = t.swap.filter(([from]) => !own.has(from));
  // 从那个包裹搬过来的、因为并它改过的，就这样定下来
  const stays = new Set(own.values());
  undo.moved = undo.moved.filter((m) => {
    if ([m.from[m.own], m.from.packageId].some((v) => own.has(String(v)))) return false;
    if (m.t === "packages") return !stays.has(m.id);
    return !(m.t === "packageLegs" && m.from.packageId === m.to.packageId && stays.has(String(m.to.packageId)));
  });
}

/** gone 已取消的包裹的费用挂在了 undo 那张单带来的包裹上，保留的单自己的包裹也并在里面：那张拆走时，这笔放到保留的单自己的包裹上。 */
function keepHosted(gone: MergeUndo, undo: MergeUndo, rest: Payload): void {
  const left = new Set(gone.swap.flatMap(([from, to]) => (to === null ? [from] : [])));
  const into = new Map(undo.swap);
  for (const m of gone.moved) {
    const at = String(m.to.scopeId);
    if (m.t !== "costEntries" || !left.has(String(m.from.scopeId)) || !undo.added.packages.includes(at)) continue;
    const own = rest.orderPackages?.find((l) => l.orderId === gone.keepId && into.get(String(l.packageId)) === at);
    if (own) undo.moved.push({ t: "costEntries", id: m.id, own: "scopeId", from: { scopeId: String(own.packageId) }, to: { scopeId: at } });
  }
}

/** 只从保留的单上摘下来的包裹（已取消、还挂着别的单）：它带来的同单号的那个归了保留的单，摘下来的就不再挂回来。 */
async function settleTwins(tx: AppDb, gone: MergeUndo, rest: Payload): Promise<void> {
  const own = (rest.orderPackages ?? []).filter((l) => l.orderId === gone.keepId).map((l) => String(l.packageId));
  if (!own.length || !gone.added.packages.length) return;
  const nos = new Map((await tx.select({ id: packages.id, no: packages.trackingNo }).from(packages).where(inArray(packages.id, [...own, ...gone.added.packages]))).map((p) => [p.id, trackingText(p.no)]));
  const theirs = new Set(gone.added.packages.flatMap((id) => nos.get(id) || []));
  const stale = new Set(own.filter((id) => theirs.has(nos.get(id) ?? "")));
  if (!stale.size) return;
  const mine = new Set((rest.orderItems ?? []).flatMap((i) => (i.orderId === gone.keepId ? [] : [i.id])));
  rest.orderPackages = rest.orderPackages!.filter((l) => l.orderId !== gone.keepId || !stale.has(String(l.packageId)));
  rest.orderItemAllocations = rest.orderItemAllocations?.filter((a) => !stale.has(String(a.packageId)) || mine.has(a.orderItemId));
}

function settleTexts(gone: MergeUndo, undo: MergeUndo): void {
  const swap = new Map(gone.swap);
  for (const x of undo.texts) {
    if (gone.texts.some((y) => y.t === x.t && y.id === x.id && y.col === x.col && y.n > x.n)) Object.assign(x, { before: swapIds(x.before, swap), after: swapIds(x.after, swap) });
  }
}

/** 接在一起的备注、锁：里面有它的一份，退的时候那一份要留下。 */
function settleFields(undo: MergeUndo, theirs: Record<string, unknown>): void {
  undo.filled = undo.filled.filter((x) => {
    const text = (x.f === "notes" || x.f === "remark") && String(theirs[x.f] ?? "").trim();
    return !text || !String(x.to ?? "").includes(text) || String(x.from ?? "").includes(text);
  });
  const locks = (theirs.fieldLocks ?? {}) as Record<string, unknown>;
  for (const x of undo.filled) {
    if (x.f !== "fieldLocks") continue;
    const to = (x.to ?? {}) as Record<string, unknown>;
    x.from = { ...((x.from ?? {}) as Record<string, unknown>), ...Object.fromEntries(Object.keys(locks).filter((k) => k in to).map((k) => [k, to[k]])) };
  }
}

/** 要跟着那张单回去的行，后来又被它改过：并成一次改动，回去时一起退掉。 */
function withLaterEdits(m: Moved, edits: readonly Moved[]): Moved {
  if (!m.n || m.from[m.own] === m.to[m.own]) return m;
  const later = edits.filter((x) => x.t === m.t && x.id === m.id && (x.n ?? 0) > m.n!).sort((a, b) => a.n! - b.n!);
  return later.reduce((a, b) => ({ ...a, from: { ...b.from, ...a.from }, to: { ...a.to, ...b.to } }), m);
}
