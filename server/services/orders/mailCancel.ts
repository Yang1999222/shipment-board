/**
 * 取消信怎么改单，以后又怎么恢复（v3.7.1）。
 *
 * 取消了的商品行记 cancelled，订单状态照常由 refreshOrderStatus 算：全取消了就是「已取消」，以后怎么重算都一样。
 * - 信里写了是哪样的，只取消那样；没写的是整单。
 * - 对不上、只取消了几件里的一部分、包裹已经发出、人恢复过的：都不动，写在最新动态里等人看。
 * - 恢复：人点「恢复」；或者后来真的发货了（发货信，或单上有了在路上的包裹）。人自己取消的单，信不会带回来。
 * - 人点「恢复」：商品和包裹一起回来，回到点取消之前的样子。信先取消了一样、人又取消整单的，那样还是取消。
 * - 合并过的单：操作记录还在原来那张名下，看的时候连还合着的那几张一起看（cancelState）；合着时取消、恢复的，
 *   说的是这个订单，恢复合掉的那张时两张都算（splitCancels）。
 */
import { and, asc, desc, eq, inArray, lt, ne, notInArray, sql } from "drizzle-orm";
import { STAGE_RANK } from "../../../src/domain/status.ts";
import type { PackageStage } from "../../../src/domain/types.ts";
import { countLines, rowIds } from "../../../shared/domain/mailCounts.ts";
import { foldRepeats, nameKey, type RepeatRow } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { itemOrder } from "../../db/itemOrder.ts";
import { auditLogs, deletedShipments, orderItems, orderPackages, orders, packageLegs, packages } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { inTrash } from "../trashState.ts";
import { withBoxes } from "./boxes.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import type { MergeDiff } from "./mergedInto.ts";
import { appendPackageEvent } from "./packageOps.ts";
import { asFieldLocks } from "./writes.ts";

export const CANCELLED = "已取消";
/** 读信读出来是这几种，就是真的发货了 */
export const SHIPPED = new Set(["运输中", "待取件", "待集运", "已签收"]);
/** 包裹到了这一步，就是已经发出 */
export const onTheWay = (stage: string | null | undefined): boolean => (STAGE_RANK[stage as PackageStage] ?? 0) >= STAGE_RANK.in_transit;

type Line = { name: string; quantity?: number; unitPrice?: number };
/** 取消、恢复的操作记录里要用到的几样。旧记录没有，都当没写 */
type CancelDiff = {
  whole?: boolean;
  itemIds?: string[];
  /** 人点取消之前就已经取消的 */
  before?: string[];
  packages?: { id: string; stage: string }[];
  shared?: string[];
  /** 只因为单上有了在路上的包裹才恢复的；packages 是跟着带回来的 */
  byPackage?: boolean;
  /** 恢复合掉的单时抄过来的：说的是哪几样商品。这一张没有的也记着，它里面还合着的单要用 */
  names?: string[];
  /** 恢复合掉的单以后，这一张是什么样；前面的都不用再看 */
  state?: Saved;
};
type CancelState = {
  by: "mail" | "user" | null; whole: boolean; itemIds: Set<string>; packages: Map<string, string>; shared: Set<string>; undone: boolean;
  /** 人点取消之前就已经取消的，整单恢复时不动 */
  before: { by: "mail" | "user" | null; itemIds: Set<string> } | null;
  /** v3.7.0 和更早的取消记录：没写包裹原来到哪一步 */
  lost: boolean;
};
type Saved = Pick<CancelState, "by" | "whole" | "undone" | "lost"> & { itemIds: string[]; packages: [string, string][]; shared: string[]; before: { by: "mail" | "user" | null; itemIds: string[] } | null };
const save = (s: CancelState): Saved => ({ ...s, itemIds: [...s.itemIds], packages: [...s.packages], shared: [...s.shared], before: s.before && { by: s.before.by, itemIds: [...s.before.itemIds] } });
const load = (s: Saved): CancelState => ({ ...s, itemIds: new Set(s.itemIds), packages: new Map(s.packages), shared: new Set(s.shared), before: s.before && { by: s.before.by, itemIds: new Set(s.before.itemIds) } });
/** 取消了的几行，同名的照没取消时那样并 */
const foldOff = <T extends RepeatRow>(rows: readonly T[]) => foldRepeats(rows.map((r) => ({ ...r, cancelled: false })));

const SPLIT = "order.cancel_split";
const ACTIONS = ["order.cancel", "order.mail_cancel", "order.cancel_undo", "order.mail_uncancel", SPLIT];
const MERGE = "order.merge";

/** 取消只记在状态上、商品没有标的（没有商品明细，或者是包裹取消的、包裹又不在看板上了）：重算不能丢。 */
export const onlyInStatus = (status: string | undefined, items: readonly { cancelled: boolean | null }[], stages: readonly string[]): boolean =>
  status === CANCELLED && !items.some((i) => i.cancelled) && (items.length ? !stages.length : stages.every((s) => s === "cancelled"));

/** 一张单名下的取消、恢复、合并，先后排好。合并和它带来的恢复同一刻的，合并在前。 */
async function cancelLogs(db: AppDb, orderId: string, until?: Date) {
  const rows = await db.select({ action: auditLogs.action, actor: auditLogs.actor, summary: auditLogs.summary, diff: auditLogs.diff, at: auditLogs.createdAt }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), inArray(auditLogs.action, [...ACTIONS, MERGE]), until && lt(auditLogs.createdAt, until)));
  return rows.sort((a, b) => a.at.getTime() - b.at.getTime() || Number(b.action === MERGE) - Number(a.action === MERGE));
}

const fresh = (undone: boolean): CancelState => ({ by: null, whole: false, itemIds: new Set(), packages: new Map(), shared: new Set(), undone, before: null, lost: false });

/** 走一条取消、恢复的记录。返回走完以后的样子。 */
function step(was: CancelState, action: string, d: CancelDiff): CancelState {
  if (d.state) return load(d.state);
  const s = load(save(was));
  if (action === "order.cancel" || action === "order.mail_cancel") {
    const user = action === "order.cancel";
    if (user) {
      // 信已经整单取消了的，人再点一次没有多取消什么，恢复时一样全回来
      s.before ??= { by: s.by, itemIds: new Set(d.before ?? (s.whole ? [] : s.itemIds)) };
      s.lost ||= !d.packages;
    }
    s.by = user ? "user" : (s.by ?? "mail");
    s.whole ||= user || Boolean(d.whole);
    for (const id of [...(d.itemIds ?? []), ...(d.before ?? [])]) s.itemIds.add(id);
    for (const p of d.packages ?? []) s.packages.set(p.id, p.stage);
    for (const id of d.shared ?? []) s.shared.add(id);
    return s;
  }
  const left = [...s.itemIds].filter((id) => d.itemIds && !d.itemIds.includes(id));
  const { before } = s;
  // 剩下的都是人点取消之前就取消了的：还是当时那个说了算
  const back = before && left.every((id) => before.itemIds.has(id));
  return { ...fresh(s.undone || action === "order.cancel_undo"), by: left.length ? (back ? before.by : s.by) : null, itemIds: new Set(left), before: left.length && !back ? before : null };
}

/** 现在的取消是谁定的、取消了什么。按操作记录从头走一遍；给了 until 就是那时候的。 */
export async function cancelState(db: AppDb, orderId: string, until?: Date): Promise<CancelState> {
  const logs = await cancelLogs(db, orderId, until);
  const trashIds = logs.flatMap((l) => (l.action === MERGE ? (l.diff as MergeDiff).trashIds : []));
  const trashId = sql<string>`${auditLogs.diff}->>'trashId'`;
  const restored = new Set(trashIds.length ? (await db.select({ id: trashId }).from(auditLogs).where(and(eq(auditLogs.action, "shipment.restore"), inArray(trashId, trashIds)))).map((r) => r.id) : []);
  let s = fresh(false);
  for (const { action, diff, at } of logs) {
    if (action !== MERGE) {
      s = step(s, action, (diff ?? {}) as CancelDiff);
      continue;
    }
    const m = diff as Merged;
    const inside = m.dropIds.filter((_, i) => !restored.has(m.trashIds[i]!));
    if (inside.length) s = joined(s, new Map(await Promise.all(inside.map(async (id) => [id, await cancelState(db, id, at)] as const))), m);
  }
  return s;
}

type Merged = MergeDiff & { packages?: Record<string, string> };
/** 合并以后：取消了哪几样照件数为准的那张，包裹几张的都有。有一张是人取消的，信就不带回来；有一张人恢复过，信就不再取消。 */
function joined(keep: CancelState, drops: ReadonlyMap<string, CancelState>, m: Merged): CancelState {
  const all = [keep, ...drops.values()];
  const base = drops.get(m.itemsFrom) ?? keep;
  // 包裹并进了别的那个的，两个编号都认
  const now = (id: string) => [id, ...(m.packages?.[id] ? [m.packages[id]] : [])];
  return {
    ...base, by: base.by && all.some((s) => s.by === "user") ? "user" : base.by, undone: all.some((s) => s.undone), lost: all.some((s) => s.lost),
    packages: new Map(all.flatMap((s) => [...s.packages].flatMap(([id, stage]) => now(id).map((x) => [x, stage] as const)))),
    shared: new Set(all.flatMap((s) => [...s.shared].flatMap(now))),
  };
}

const log = (db: AppDb, orderId: string, action: string, actor: string, summary: string, diff: CancelDiff, createdAt = new Date()) =>
  db.insert(auditLogs).values({ actor, action, objectType: "order", objectId: orderId, summary, diff, createdAt });

async function linkedPackages(db: AppDb, orderId: string) {
  return db.select({ id: packages.id, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(orderPackages.packageId, packages.id)).where(eq(orderPackages.orderId, orderId));
}

/** 这几个包裹里，还装着别的单的。 */
async function sharedBoxes(db: AppDb, orderId: string, boxes: readonly { id: string }[]): Promise<Set<string>> {
  if (!boxes.length) return new Set();
  return new Set((await db.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, boxes.map((p) => p.id)), ne(orderPackages.orderId, orderId)))).map((r) => r.id));
}

/** 这几个包裹里，还装着没取消的别的单的（besides 不算）。 */
export async function heldLive(db: AppDb, boxIds: readonly string[], besides: readonly string[]): Promise<Set<string>> {
  if (!boxIds.length) return new Set();
  return new Set((await db.select({ id: orderPackages.packageId }).from(orderPackages).innerJoin(orders, eq(orders.id, orderPackages.orderId))
    .where(and(inArray(orderPackages.packageId, [...boxIds]), notInArray(orders.id, [...besides]), ne(orders.status, CANCELLED)))).map((r) => r.id));
}

/** 跟着取消了的包裹里又装着没取消的单了：不算它停的，改记成共用的。 */
const giveUp = (s: CancelState, held: ReadonlySet<string>): CancelState => ({ ...s, packages: new Map([...s.packages].filter(([id]) => !held.has(id))), shared: new Set([...s.shared, ...[...s.packages.keys()].filter((id) => held.has(id))]) });

/** 这一张在最近删除里的时候，它和别的单共用的包裹并进了同号的另一个（trashId 是它那一条）：取消时记的包裹，两个编号都认。 */
export async function knowTwins(db: AppDb, orderId: string, trashId: string): Promise<void> {
  const hits = await db.select({ v: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, sql`${deletedShipments.payload}->'merged'->0->'trash' @> ${JSON.stringify([{ id: trashId, own: false }])}::jsonb`));
  const swap = hits.flatMap((h) => (h.v as unknown as { merged: { trash: { id: string; swap: [string, string][] }[] }[] }).merged[0]!.trash.filter((t) => t.id === trashId).flatMap((t) => t.swap));
  if (!swap.length) return;
  const s = await cancelState(db, orderId);
  const also = swap.filter(([from, to]) => s.shared.has(from) && !s.shared.has(to)).map(([, to]) => to);
  if (s.by && also.length) await log(db, orderId, SPLIT, currentActor(), "共用的包裹并进了同号的另一个", { state: { ...save(s), shared: [...s.shared, ...also] } });
}

/**
 * 这一张没有取消，包裹却跟着共用它的别的单取消了（别的单取消时，这一张在最近删除里，或者自己也取消着）：
 * 包裹回到当时那一步，别的单改记成共用的。包裹单独取消的，不动。
 */
export async function reviveShared(db: AppDb, orderId: string): Promise<void> {
  const [order] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
  const items = await db.select({ off: orderItems.cancelled }).from(orderItems).where(eq(orderItems.orderId, orderId));
  if (!order || (items.length ? items.every((i) => i.off) : order.status === CANCELLED)) return;
  const off = (await linkedPackages(db, orderId)).filter((p) => p.stage === "cancelled").map((p) => p.id);
  if (!off.length) return;
  const others = await db.selectDistinct({ id: orderPackages.orderId }).from(orderPackages).where(and(inArray(orderPackages.packageId, off), ne(orderPackages.orderId, orderId)));
  const back = new Map<string, string>();
  for (const { id } of others) {
    const s = await cancelState(db, id);
    const held = new Set(off.filter((x) => s.packages.has(x)));
    if (!held.size) continue;
    for (const x of held) if (!back.has(x)) back.set(x, s.packages.get(x)!);
    await log(db, id, SPLIT, currentActor(), "共用包裹的另一张没有取消，包裹恢复", { state: save(giveUp(s, held)) });
  }
  const turned = [...back].filter(([, stage]) => stage !== "cancelled");
  for (const [id, stage] of turned) await db.update(packages).set({ stage: stage as PackageStage }).where(eq(packages.id, id));
  for (const [id, stage] of turned) await setStage(db, id, stage as PackageStage, "订单没有取消，恢复");
}

async function setStage(db: AppDb, packageId: string, stage: PackageStage, summary: string) {
  await db.update(packages).set({ stage, latestSummary: summary, updatedAt: new Date() }).where(eq(packages.id, packageId));
  const { mirrorPackageOntoOpenLeg } = await import("../packageLegs.ts");
  await mirrorPackageOntoOpenLeg(db, packageId, { stage, latestSummary: summary });
  await appendPackageEvent(db, packageId, { occurredAt: new Date().toISOString(), summary, eventType: stage === "cancelled" ? "mail_cancel" : "cancel_undo" });
}

/** 刚建的单就是取消的（取消信比确认信先到、导入了一张已取消的）：记下来，以后的确认信不会把它变回待发货。 */
export async function bornCancelled(db: AppDb, orderId: string, actor: string) {
  const itemIds = (await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId))).map((i) => i.id);
  await log(db, orderId, actor === "mail_job" ? "order.mail_cancel" : "order.cancel", actor, "建单时就是已取消", { whole: !itemIds.length, itemIds });
}

/** 来了取消信。要在锁着这一单的事务里调；只改商品、包裹和最新动态，状态由调用的人重算。 */
export async function cancelByMail(db: AppDb, orderId: string, lines: readonly Line[], actor: string): Promise<{ summary: string }> {
  const note = (summary: string) => ({ summary });
  if ((await cancelState(db, orderId)).undone) return note("来信说取消了。这一单你恢复过，没有动");
  const all = await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(...itemOrder));
  const own = foldRepeats(all.filter((i) => !i.cancelled && i.quantity > 0));
  const told = lines.map((l) => ({ name: l.name, quantity: l.quantity ?? 1, unitPrice: l.unitPrice }));
  // 同一样又来一封取消信：不能再拿它去对剩下的那样
  const before = countLines(foldOff(all.filter((i) => i.cancelled)), told, false);
  const rest = told.filter((l) => !before.get(l));
  if (all.length && !own.length) return note(CANCELLED);
  if (told.length && !rest.length) return note(`「${told[0]!.name.slice(0, 40)}」${CANCELLED}`);

  // 手动录的单，商品名常是自己起的：两边都只有一样，就当同一样
  const hits = countLines(own, rest, rest.length === 1 && (await typedByUser(db, orderId)));
  const gone = rest.length ? rest.flatMap((l) => { const c = hits.get(l); return c && c.had <= l.quantity ? c.rows : []; }) : own;
  if (rest.length && !gone.length) {
    const some = rest.map((l) => hits.get(l)).find(Boolean);
    return note(some ? `来信说「${some.row.name.slice(0, 40)}」取消了，单里有 ${some.had} 件，看不出是不是都取消了，没有动` : `来信说「${rest[0]!.name.slice(0, 40)}」取消了，和单里的商品对不上，没有动`);
  }
  const left = own.length - gone.length;
  const boxes = await linkedPackages(db, orderId);
  if (!left && boxes.some((p) => onTheWay(p.stage))) return note("来信说取消了，但包裹已经发出，没有动");

  const itemIds = rowIds(gone);
  if (itemIds.length) await db.update(orderItems).set({ cancelled: true }).where(inArray(orderItems.id, itemIds));
  const live = left ? [] : boxes.filter((p) => p.stage !== "cancelled");
  // 还装着别的单的包裹，不能跟着取消
  const shared = await sharedBoxes(db, orderId, live);
  const stopped = live.filter((p) => !shared.has(p.id)).map((p) => ({ id: p.id, stage: p.stage ?? "unknown" }));
  const summary = left ? `${[...new Set(gone.map((i) => `「${i.name.slice(0, 40)}」`))].join("")}${CANCELLED}` : CANCELLED;
  for (const p of stopped) await setStage(db, p.id, "cancelled", "来信说订单取消了");
  await log(db, orderId, "order.mail_cancel", actor, `来信说取消了：${summary}`, { whole: !told.length, itemIds, packages: stopped, shared: [...shared] });
  return note(summary);
}

async function typedByUser(db: AppDb, orderId: string): Promise<boolean> {
  const [made] = await db.select({ actor: auditLogs.actor }).from(auditLogs).where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), eq(auditLogs.action, "order.create"))).limit(1);
  return Boolean(made) && made!.actor !== "mail_job";
}

/**
 * 跟着取消的包裹，各回到哪一步。
 * - 旧版本的取消记录没写：看分段，旧版本取消时没动它，还是原来的；分段是已取消的，是更早单独取消的，不回来。
 *   连分段都没有：回到「待发货」。不动的话整单还是已取消，等于没恢复；写成更后面的又退不回来，待发货的查一次物流就跟上。
 * - 人点了恢复，包裹却一个都回不来（都是单独取消的）：也回到「待发货」，不然还是已取消。
 */
async function comeBack(db: AppDb, boxes: readonly { id: string; stage: string | null }[], state: CancelState, person: boolean): Promise<[id: string, stage: PackageStage][]> {
  const off = boxes.filter((p) => p.stage === "cancelled").map((p) => p.id);
  const legs = state.lost && off.length ? await db.select({ id: packageLegs.packageId, stage: packageLegs.stage }).from(packageLegs).where(inArray(packageLegs.packageId, off)).orderBy(asc(packageLegs.seq)) : [];
  const last = new Map(legs.map((l) => [l.id, l.stage]));
  const back = off.flatMap((id): [string, PackageStage][] => {
    const stage = state.packages.get(id) ?? (state.lost ? (last.get(id) ?? "pending_ship") : "cancelled");
    return stage === "cancelled" ? [] : [[id, stage as PackageStage]];
  });
  return person && !back.length && off.length === boxes.length ? off.map((id) => [id, "pending_ship"]) : back;
}

/** 恢复这几行，和跟着取消的包裹。itemIds 不给就是全部。 */
async function bringBack(db: AppDb, orderId: string, state: CancelState, itemIds?: string[], person = false) {
  const off = and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, true), itemIds && inArray(orderItems.id, itemIds));
  const back = await db.update(orderItems).set({ cancelled: false }).where(off).returning({ id: orderItems.id });
  // 没有商品明细的单，取消只记在状态上
  await db.update(orders).set({ status: "待发货" }).where(and(eq(orders.id, orderId), eq(orders.status, CANCELLED)));
  await reviveShared(db, orderId);
  const revived = await comeBack(db, await linkedPackages(db, orderId), state, person);
  for (const [id, stage] of revived) await setStage(db, id, stage, "订单没有取消，恢复");
  return { itemIds: back.map((r) => r.id), packages: revived.map(([id, stage]) => ({ id, stage })) };
}

/**
 * 又来了一封信：说已经发货的，把信取消过的带回来。返回恢复没恢复。
 * 信里列了商品的只恢复那几样；没列，或者单里和信里都只有一样、名字对不上的，整单恢复。
 */
export async function backByShipMail(db: AppDb, order: { id: string; status: string }, mail: { status?: string; items?: readonly Line[]; unmatched?: string }): Promise<boolean> {
  if (!SHIPPED.has(mail.status ?? "")) return false;
  const off = await withBoxes(db, await db.select().from(orderItems).where(and(eq(orderItems.orderId, order.id), eq(orderItems.cancelled, true))));
  if (!off.length && order.status !== CANCELLED) return false;
  const state = await cancelState(db, order.id);
  if (state.by !== "mail") return false;
  const lines = (mail.items ?? []).map((l) => ({ name: l.name, quantity: l.quantity ?? 1, unitPrice: l.unitPrice }));
  const mine = off.filter((i) => state.whole || state.itemIds.has(i.id));
  const hit = [...countLines(foldOff(mine), lines, false).values()].flatMap((c) => rowIds(c?.rows ?? []));
  const whole = !hit.length && order.status === CANCELLED && (!lines.length || (mail.unmatched ?? "same") === "same");
  if (!hit.length && !whole) return false;
  const { itemIds } = await bringBack(db, order.id, state, whole ? undefined : hit);
  await log(db, order.id, "order.mail_uncancel", "mail_job", "又来了发货信，恢复", whole ? {} : { itemIds });
  return true;
}

/** 信取消的单上有了在路上的包裹（来信、手动加的都算）：没有取消，恢复。 */
export async function backByPackage(db: AppDb, orderId: string, moving: readonly string[]): Promise<boolean> {
  if (!moving.length) return false;
  const state = await cancelState(db, orderId);
  // 取消时就和别的单共用的包裹，动了不代表这一单发货了
  if (state.by !== "mail" || moving.every((id) => state.shared.has(id))) return false;
  const { packages: revived } = await bringBack(db, orderId, state);
  await log(db, orderId, "order.mail_uncancel", currentActor(), "单上有了在路上的包裹，恢复", { byPackage: true, packages: revived });
  return true;
}

/**
 * 恢复以后，最新动态还写着「已取消」「『某样』已取消」的，改成现在的样子：还有取消着的写是哪几样，没有就写状态。写的是别的事、人锁了这一栏的，不动。
 * turned：恢复合掉的单时，这一张的取消刚照实改过：有取消着的，原来写的什么都改。
 */
export async function settleSummary(db: AppDb, orderId: string, status: string, turned = false) {
  const [order] = await db.select({ said: orders.latestSummary, locks: orders.fieldLocks }).from(orders).where(eq(orders.id, orderId));
  if (!order || asFieldLocks(order.locks).latestSummary?.locked) return;
  const stale = /^(「.*」)?已取消$/s.test(order.said ?? "");
  if (!stale && !turned) return;
  const off = await db.select({ name: orderItems.name }).from(orderItems).where(and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, true))).orderBy(...itemOrder);
  if (!stale && status !== CANCELLED && !off.length) return;
  const latestSummary = status === CANCELLED || !off.length ? status : `${[...new Set(off.map((i) => `「${i.name.slice(0, 40)}」`))].join("")}${CANCELLED}`;
  if (latestSummary !== order.said) await db.update(orders).set({ latestSummary }).where(eq(orders.id, orderId));
}

type Split = {
  keepId: string;
  dropId: string;
  /** 合并时编号换成了哪个 */
  swap: ReadonlyMap<string, string | null>;
  /** 合并前就取消了的商品行；v3.7.0 合的没记 */
  off?: readonly string[];
  /** 合着时存在最近删除里、这次放回来的商品行和包裹：合着时改的它们没跟上 */
  stored: ReadonlySet<string>;
};
type Since = { action: string; actor: string; summary: string; at: Date; d: CancelDiff };
type Told = (d: CancelDiff, rows: readonly { id: string; name: string }[]) => { hit: ReadonlySet<string>; names: string[] };

/**
 * 恢复合掉的单、东西都放回去以后：合着时取消、恢复的，两张都照做一遍，各记下现在是什么样，以后各自恢复得了。
 * 只因为包裹在路上才自动恢复的不算：退回去，重算状态时看各自的包裹。
 * reopened：保留的单整单恢复过，不再算已取消；turned：取消改过的是哪几张。
 */
export async function splitCancels(db: AppDb, p: Split): Promise<{ reopened: boolean; turned: Set<string> }> {
  const none = { reopened: false, turned: new Set<string>() };
  const [merge] = await db.select({ at: auditLogs.createdAt }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, p.keepId), eq(auditLogs.action, MERGE), sql`${auditLogs.diff}->'dropIds' @> to_jsonb(${p.dropId}::text)`)).orderBy(desc(auditLogs.createdAt)).limit(1);
  if (!merge) return none;
  const since: Since[] = (await cancelLogs(db, p.keepId)).filter((l) => l.action !== MERGE && l.action !== SPLIT && l.at >= merge.at).map((l) => ({ ...l, d: (l.diff ?? {}) as CancelDiff }));
  if (!since.length) return none;
  const ids = [...new Set(since.flatMap((l) => [...(l.d.itemIds ?? [])]))];
  const nameOf = new Map(ids.length ? (await db.select({ id: orderItems.id, name: orderItems.name }).from(orderItems).where(inArray(orderItems.id, ids))).map((i) => [i.id, nameKey(i.name)]) : []);
  // 合着时单上的那几行
  const seen = (await db.select({ id: orderItems.id, name: orderItems.name }).from(orderItems).where(inArray(orderItems.orderId, [p.keepId, p.dropId]))).filter((i) => !p.stored.has(i.id));
  /** 说的是这一张的哪几行：先按名字找，没有同名的才按合并时对上的（名字是自己起的）。同名的只动了其中一行，就只算和它对上的那行 */
  const told: Told = (d, rows) => {
    const hit = new Set<string>();
    const add = (list: readonly { id: string }[]) => list.forEach((r) => hit.add(r.id));
    for (const id of d.itemIds ?? []) {
      const [same, pair] = [rows.filter((r) => r.id === id), rows.filter((r) => p.swap.get(r.id) === id)];
      const named = rows.filter((r) => nameKey(r.name) === nameOf.get(id));
      const part = seen.some((i) => nameKey(i.name) === nameOf.get(id) && !d.itemIds!.includes(i.id)) ? named.filter((r) => pair.includes(r)) : [];
      add(same.length ? same : part.length ? part : named.length ? named : pair);
    }
    add(rows.filter((r) => d.names?.includes(nameKey(r.name))));
    return { hit, names: [...new Set([...(d.names ?? []), ...(d.itemIds ?? []).flatMap((id) => nameOf.get(id) ?? [])])] };
  };
  for (const orderId of [p.dropId, p.keepId]) if (await replay(db, orderId, p, merge.at, since, told)) none.turned.add(orderId);
  return { ...none, reopened: since.some((l) => /undo|uncancel/.test(l.action) && (!l.d.itemIds || l.d.whole) && !l.d.byPackage) };
}

/** 一张单从合并前的样子起，把合着时的取消、恢复照做一遍。返回改没改。 */
async function replay(db: AppDb, orderId: string, p: Split, at: Date, since: readonly Since[], told: Told): Promise<boolean> {
  const [order] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
  const rows = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(...itemOrder);
  const boxes = await linkedPackages(db, orderId);
  // 合着时只算一张单的包裹，拆开以后是两张共用的
  const common = await sharedBoxes(db, orderId, boxes);
  // 这中间恢复了的别的单也用着的：不能再跟着取消
  const held = await heldLive(db, boxes.map((b) => b.id), [p.keepId, p.dropId]);
  const mine = orderId === p.dropId;
  const auto = since.some((l) => l.d.byPackage);
  // 一直在保留的单上的，已经是对的；自动恢复过才要退回去
  if (!mine && !auto && !rows.some((r) => p.stored.has(r.id)) && !boxes.some((b) => p.stored.has(b.id))) {
    const s = await cancelState(db, orderId);
    if (s.by && rows.every((r) => r.cancelled) && [...common].some((id) => !s.shared.has(id))) await log(db, orderId, SPLIT, currentActor(), "合并的单恢复了，包裹是两张共用的", { state: { ...save(s), shared: [...new Set([...s.shared, ...common])] } });
    return false;
  }

  let s = await cancelState(db, orderId, at);
  const off = new Map(rows.map((r) => [r.id, p.stored.has(r.id) || !p.off ? r.cancelled : p.off.includes(r.id)]));
  const stages = new Map(boxes.map((b) => [b.id, b.stage ?? "unknown"]));
  let status = order!.status;
  for (const { action, actor, summary, d, at: when } of since) {
    if (d.byPackage) continue;
    const { hit, names } = told(d, rows);
    const gone = rows.filter((r) => off.get(r.id));
    const copy: CancelDiff = d.itemIds ? { names } : {};
    if (action === "order.cancel" || action === "order.mail_cancel") {
      const user = action === "order.cancel";
      const all = user || Boolean(d.whole);
      const more = rows.filter((r) => !off.get(r.id) && (all || hit.has(r.id)));
      for (const r of more) off.set(r.id, true);
      const stopped = boxes.flatMap((b) => {
        const same = d.packages?.find((x) => x.id === b.id || x.id === p.swap.get(b.id));
        const stage = same && same.id !== b.id ? stages.get(b.id)! : same?.stage;
        return stage && stage !== "cancelled" && !held.has(b.id) ? [{ id: b.id, stage }] : [];
      });
      // 合着时一样都不剩，才连包裹一起取消的；这一张还有别的商品，包裹照旧
      if (!all && rows.some((r) => !off.get(r.id))) for (const x of stopped.splice(0)) stages.set(x.id, x.stage);
      for (const x of stopped) stages.set(x.id, "cancelled");
      if (!rows.length) status = CANCELLED;
      Object.assign(copy, { whole: all, itemIds: more.map((r) => r.id), packages: stopped, shared: [...(d.shared ?? []), ...(rows.some((r) => !off.get(r.id)) ? [] : common)] }, user ? { before: gone.map((r) => r.id) } : {});
      if (all || more.length) s = step(s, action, copy);
    } else if (action !== "order.mail_uncancel" || s.by !== "user") {
      // 这一张是人自己取消的，信不带回来。整单恢复：点取消之前就取消了的不动，全是之前取消的才都回来（同 undoCancel）
      const whole = !d.itemIds || Boolean(d.whole);
      const later = action === "order.cancel_undo" ? gone.filter((r) => !s.before?.itemIds.has(r.id)) : gone;
      const back = whole ? (later.length ? later : gone) : gone.filter((r) => hit.has(r.id));
      if (whole || back.length) {
        for (const r of back) off.set(r.id, false);
        for (const [id, stage] of await comeBack(db, boxes.map((b) => ({ id: b.id, stage: stages.get(b.id)! })), s, action === "order.cancel_undo")) stages.set(id, stage);
        if (status === CANCELLED && whole) status = "待发货";
        if (back.length < gone.length) copy.itemIds = back.map((r) => r.id);
        s = step(s, action, copy);
      } else copy.itemIds = [];
      copy.whole = whole;
    }
    // 它里面还合着的单，恢复时要从这里接着看
    if (mine) await log(db, orderId, action, actor, summary, copy, when);
  }

  // 一直在保留的单上的商品已经是对的，走这一遍只为记下取消了什么；自动恢复过才要退回去
  if (!mine && !auto) for (const r of rows) if (!p.stored.has(r.id)) off.set(r.id, r.cancelled);
  s = giveUp(s, held);
  // 自动恢复时跟着回来、之后没再动过的包裹，也退回已取消
  const revived = new Map(since.flatMap((l) => (l.d.byPackage ? (l.d.packages ?? []) : [])).map((x) => [x.id, x.stage]));
  if (s.by && rows.length && rows.every((r) => off.get(r.id))) for (const b of boxes) if (revived.get(b.id) === stages.get(b.id)) stages.set(b.id, "cancelled");

  const flipped = rows.filter((r) => r.cancelled !== off.get(r.id));
  for (const cancelled of [true, false]) {
    const list = flipped.filter((r) => off.get(r.id) === cancelled).map((r) => r.id);
    if (list.length) await db.update(orderItems).set({ cancelled }).where(inArray(orderItems.id, list));
  }
  if (status !== order!.status) await db.update(orders).set({ status }).where(eq(orders.id, orderId));
  await log(db, orderId, SPLIT, currentActor(), "合并的单恢复了，取消到哪一步各自记", { state: save(s) });
  // 先都改好再写动态：写动态会重算状态，改到一半会看错
  const turned = boxes.filter((b) => stages.get(b.id) !== (b.stage ?? "unknown"));
  for (const b of turned) await db.update(packages).set({ stage: stages.get(b.id) as PackageStage }).where(eq(packages.id, b.id));
  for (const b of turned) await setStage(db, b.id, stages.get(b.id) as PackageStage, stages.get(b.id) !== "cancelled" ? "订单没有取消，恢复" : s.by === "user" ? "订单取消了" : "来信说订单取消了");
  return flipped.length > 0 || status !== order!.status;
}

/** 人点「恢复」。恢复过的单，以后的取消信只提醒、不再动它。 */
export function undoCancel(db: AppDb, orderId: string, itemIds?: string[]) {
  return withOrder(db, orderId, async (tx) => {
    const [order] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
    const off = await tx.select({ id: orderItems.id }).from(orderItems).where(and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, true)));
    if (itemIds ? !off.some((i) => itemIds.includes(i.id)) : !off.length && order!.status !== CANCELLED) return { ok: false as const, message: "已经恢复了，刷新看看" };
    const state = await cancelState(tx, orderId);
    // 整单恢复：点取消之前就取消了的不动。全是之前取消的，就是要它们回来
    const mine = off.map((i) => i.id).filter((id) => !state.before?.itemIds.has(id));
    const { itemIds: back } = await bringBack(tx, orderId, state, itemIds ?? (mine.length ? mine : undefined), true);
    await log(tx, orderId, "order.cancel_undo", currentActor(), "没有取消，恢复", back.length < off.length ? { itemIds: back, whole: !itemIds } : {});
    const status = await refreshOrderStatus(tx, orderId);
    await settleSummary(tx, orderId, status);
    await enqueueNotionMirrorJob(tx, orderId);
    return { ok: true as const, status, orderId };
  });
}
