/**
 * 取消信怎么改单，以后又怎么恢复（v3.7.1）。
 *
 * 取消了的商品行记 cancelled，订单状态照常由 refreshOrderStatus 算：全取消了就是「已取消」，以后怎么重算都一样。
 * - 信里写了是哪样的，只取消那样；没写的是整单。
 * - 对不上、只取消了几件里的一部分、包裹已经发出、人恢复过的：都不动，写在最新动态里等人看。
 * - 恢复：人点「恢复」；或者后来真的发货了（发货信，或单上有了在路上的包裹）。人自己取消的单，信不会带回来。
 */
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { STAGE_RANK } from "../../../src/domain/status.ts";
import type { PackageStage } from "../../../src/domain/types.ts";
import { countLines, rowIds } from "../../../shared/domain/mailCounts.ts";
import { foldRepeats, type RepeatRow } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItems, orderPackages, orders, packages } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { withBoxes } from "./boxes.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import { appendPackageEvent } from "./packageOps.ts";

export const CANCELLED = "已取消";
/** 读信读出来是这几种，就是真的发货了 */
const SHIPPED = new Set(["运输中", "待取件", "待集运", "已签收"]);
/** 包裹到了这一步，就是已经发出 */
export const onTheWay = (stage: string | null | undefined): boolean => (STAGE_RANK[stage as PackageStage] ?? 0) >= STAGE_RANK.in_transit;

type Line = { name: string; quantity?: number; unitPrice?: number };
/** 取消、恢复的操作记录里要用到的几样。旧记录没有，都当没写 */
type CancelDiff = { whole?: boolean; itemIds?: string[]; packages?: { id: string; stage: string }[]; shared?: string[] };
/** 取消了的几行，同名的照没取消时那样并 */
const foldOff = <T extends RepeatRow>(rows: readonly T[]) => foldRepeats(rows.map((r) => ({ ...r, cancelled: false })));
type CancelState = { by: "mail" | "user" | null; whole: boolean; itemIds: Set<string>; packages: Map<string, string>; shared: Set<string>; undone: boolean };

const ACTIONS = ["order.cancel", "order.mail_cancel", "order.cancel_undo", "order.mail_uncancel"];

/** 现在的取消是谁定的、取消了什么。按操作记录从头走一遍。 */
export async function cancelState(db: AppDb, orderId: string): Promise<CancelState> {
  const logs = await db.select({ action: auditLogs.action, diff: auditLogs.diff }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), inArray(auditLogs.action, ACTIONS))).orderBy(asc(auditLogs.createdAt));
  const fresh = (undone: boolean): CancelState => ({ by: null, whole: false, itemIds: new Set(), packages: new Map(), shared: new Set(), undone });
  let s = fresh(false);
  for (const { action, diff } of logs) {
    const d = (diff ?? {}) as CancelDiff;
    if (action === "order.cancel" || action === "order.mail_cancel") {
      const user = action === "order.cancel";
      s.by = user ? "user" : (s.by ?? "mail");
      s.whole ||= user || Boolean(d.whole);
      for (const id of d.itemIds ?? []) s.itemIds.add(id);
      for (const p of d.packages ?? []) s.packages.set(p.id, p.stage);
      for (const id of d.shared ?? []) s.shared.add(id);
    } else {
      const left = [...s.itemIds].filter((id) => d.itemIds && !d.itemIds.includes(id));
      const by = left.length ? s.by : null;
      s = { ...fresh(s.undone || action === "order.cancel_undo"), by, itemIds: new Set(left) };
    }
  }
  return s;
}

const log = (db: AppDb, orderId: string, action: string, actor: string, summary: string, diff: CancelDiff) =>
  db.insert(auditLogs).values({ actor, action, objectType: "order", objectId: orderId, summary, diff });

async function linkedPackages(db: AppDb, orderId: string) {
  return db.select({ id: packages.id, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(orderPackages.packageId, packages.id)).where(eq(orderPackages.orderId, orderId));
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
  const all = await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id));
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
  const shared = live.length ? new Set((await db.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, live.map((p) => p.id)), ne(orderPackages.orderId, orderId)))).map((r) => r.id)) : new Set<string>();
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

/** 恢复这几行，和跟着取消的包裹。itemIds 不给就是全部。 */
async function bringBack(db: AppDb, orderId: string, state: CancelState, itemIds?: string[]) {
  const off = and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, true), itemIds && inArray(orderItems.id, itemIds));
  const back = await db.update(orderItems).set({ cancelled: false }).where(off).returning({ id: orderItems.id });
  for (const p of await linkedPackages(db, orderId)) {
    const was = state.packages.get(p.id);
    if (was && p.stage === "cancelled") await setStage(db, p.id, was as PackageStage, "订单没有取消，恢复");
  }
  // 没有商品明细的单，取消只记在状态上
  await db.update(orders).set({ status: "待发货" }).where(and(eq(orders.id, orderId), eq(orders.status, CANCELLED)));
  return back.map((r) => r.id);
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
  const itemIds = await bringBack(db, order.id, state, whole ? undefined : hit);
  await log(db, order.id, "order.mail_uncancel", "mail_job", "又来了发货信，恢复", whole ? {} : { itemIds });
  return true;
}

/** 信取消的单上有了在路上的包裹（来信、手动加的都算）：没有取消，恢复。 */
export async function backByPackage(db: AppDb, orderId: string, moving: readonly string[]): Promise<boolean> {
  if (!moving.length) return false;
  const state = await cancelState(db, orderId);
  // 取消时就和别的单共用的包裹，动了不代表这一单发货了
  if (state.by !== "mail" || moving.every((id) => state.shared.has(id))) return false;
  await bringBack(db, orderId, state);
  await log(db, orderId, "order.mail_uncancel", currentActor(), "单上有了在路上的包裹，恢复", {});
  return true;
}

/** 人点「恢复」。恢复过的单，以后的取消信只提醒、不再动它。 */
export function undoCancel(db: AppDb, orderId: string, itemIds?: string[]) {
  return withOrder(db, orderId, async (tx) => {
    const [order] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
    const off = await tx.select({ id: orderItems.id }).from(orderItems).where(and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, true)));
    if (itemIds ? !off.some((i) => itemIds.includes(i.id)) : !off.length && order!.status !== CANCELLED) return { ok: false as const, message: "已经恢复了，刷新看看" };
    const back = await bringBack(tx, orderId, await cancelState(tx, orderId), itemIds);
    await log(tx, orderId, "order.cancel_undo", currentActor(), "没有取消，恢复", itemIds && back.length < off.length ? { itemIds: back } : {});
    const status = await refreshOrderStatus(tx, orderId);
    await tx.update(orders).set({ latestSummary: status }).where(and(eq(orders.id, orderId), eq(orders.latestSummary, CANCELLED)));
    await enqueueNotionMirrorJob(tx, orderId);
    return { ok: true as const, status, orderId };
  });
}
