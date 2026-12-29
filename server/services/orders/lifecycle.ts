/** orders · lifecycle (split from server/services/orders.ts). */
import { currentActor } from "../../identity.ts";
import { selectPackagesForFinalDelivery } from "../../../src/domain/consolidation.ts";
import { recomputeOrderStatus } from "../../../src/domain/status.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, consolidationPackages, orderItemAllocations, orderItems, orderPackages, orders, packages } from "../../db/schema.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { and, eq, inArray } from "drizzle-orm";
import { isSplit } from "../../../shared/domain/parcels.ts";
import { withBoxes } from "./boxes.ts";
import { withOrder } from "./lock.ts";
import { backByPackage, CANCELLED, cancelState, heldLive, onlyInStatus, onTheWay, settleSummary } from "./mailCancel.ts";
import { appendPackageEvent } from "./packageOps.ts";
import { stageToPackageView } from "./queries.ts";

/** 真正要送到手的包裹。T09: inbound members of a consolidation with outbound do not count for final delivery. */
export async function finalPackages<T extends { id: string }>(db: AppDb, views: T[]) {
  // Load full consolidation graphs (not only edges whose package is on this order),
  // otherwise multi-order 合箱 under-weights the shared outbound (stress/T09).
  const partial = views.length ? await db.select().from(consolidationPackages).where(inArray(consolidationPackages.packageId, views.map((v) => v.id))) : [];
  const consolIds = [...new Set(partial.map((e) => e.consolidationId))];
  const edges = consolIds.length ? await db.select().from(consolidationPackages).where(inArray(consolidationPackages.consolidationId, consolIds)) : [];
  return selectPackagesForFinalDelivery(views, edges);
}

export async function refreshOrderStatus(db: AppDb, orderId: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  const linked = await db
    .select({ pkg: packages })
    .from(orderPackages)
    .innerJoin(packages, eq(orderPackages.packageId, packages.id))
    .where(eq(orderPackages.orderId, orderId));
  const readItems = () => db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  let items = await readItems();
  // 信说取消了，单上却有了在路上的包裹：没有取消
  const revived = items.length > 0 && items.every((it) => it.cancelled) && (await backByPackage(db, orderId, linked.filter((l) => onTheWay(l.pkg.stage)).map((l) => l.pkg.id)));
  if (revived) items = await readItems();

  const views = linked.map((l) => ({
    id: l.pkg.id,
    stage: stageToPackageView(l.pkg.stage),
    trackingNo: l.pkg.trackingNo,
    carrier: l.pkg.carrier,
  }));
  const forFinal = await finalPackages(db, views);

  const itemIds = items.map((it) => it.id);
  const allocRows = itemIds.length
    ? await db
        .select({
          orderItemId: orderItemAllocations.orderItemId,
          packageId: orderItemAllocations.packageId,
          quantity: orderItemAllocations.quantity,
        })
        .from(orderItemAllocations)
        .where(inArray(orderItemAllocations.orderItemId, itemIds))
    : [];
  const stageByPkg = new Map(views.map((v) => [v.id, v.stage]));
  const slot = (packageId: string, quantity: number) => {
    const stage = stageByPkg.get(packageId) || "unknown";
    return { packageId, quantity, delivered: stage === "delivered", cancelled: stage === "cancelled" };
  };
  // 同名重复的几行只算一份，不然只买一件的单签收了还是「部分签收」
  const folded = items.length ? foldRepeats(await withBoxes(db, items)) : undefined;
  // 只分清了一部分：没分到商品的包裹里还有剩下的件，照没分过时那样一个包裹顶一份。不然几个包裹都到了，还一直是「部分签收」
  const packed = new Set(allocRows.map((a) => a.packageId));
  const live = items.filter((it) => !it.cancelled).map((it) => it.id);
  const placed = allocRows.reduce((n, a) => n + (live.includes(a.orderItemId) && stageByPkg.get(a.packageId) !== "cancelled" ? a.quantity : 0), 0);
  const pieces = (folded ?? []).reduce((n, it) => n + (it.cancelled ? 0 : it.quantity), 0);
  const short = pieces > placed;
  const bare = short ? forFinal.filter((p) => !packed.has(p.id) && p.stage !== "cancelled") : [];
  const parted = items.some((it) => isSplit(it.raw, orderId));
  // 只有一个包裹、没分过、签收了的：看得出整单都在里面，就是都到了
  const boxes = views.filter((v) => v.stage !== "cancelled");
  const only = !allocRows.length && !parted && pieces > 1 && boxes.length === 1 && boxes[0]!.stage === "delivered" && !order?.fulfillmentConfirmedAt ? boxes[0]! : null;
  const whole = only && forFinal.some((p) => p.id === only.id) && (await (await import("./wholeParcel.ts")).allInOne(db, orderId, pieces));
  const allocations = allocRows.length ? [...allocRows.map((a) => slot(a.packageId, a.quantity)), ...bare.map((p) => slot(p.id, p.fulfillmentSlots ?? 1))] : whole ? [slot(only.id, pieces)] : undefined;

  // Empty item rows = legacy "no manifesto" (omit), not quantityUnknown ([]).
  // 没有商品明细的单取消时，和别的单共用的包裹没跟着取消，不算它
  const shared = order?.status === CANCELLED && !items.length && views.some((v) => v.stage !== "cancelled") ? (await cancelState(db, orderId)).shared : new Set<string>();
  const bareCancelled = onlyInStatus(order?.status, items, views.filter((v) => !shared.has(v.id)).map((v) => v.stage));
  const status = bareCancelled ? CANCELLED : recomputeOrderStatus(forFinal, {
    items: folded?.map((it) => ({ quantity: it.quantity, cancelled: Boolean(it.cancelled) })),
    shipmentsCompleteConfirmed: Boolean(order?.fulfillmentConfirmedAt),
    allocations,
    unplaced: !allocations && parted,
  });

  await db
    .update(orders)
    .set({ status, updatedAt: new Date() })
    .where(eq(orders.id, orderId));
  if (revived) await settleSummary(db, orderId, status);

  return status;
}

/**
 * T17: cancel remaining delivery — mark items cancelled + packages cancelled,
 * recompute to 已取消 (never 已签收 via zero remaining qty).
 * 包裹里还装着没取消的别的单的，不跟着取消，不然那一单也成了已取消。
 */
export function cancelOrder(db: AppDb, orderId: string, opts?: { actor?: string; note?: string }) {
  return withOrder(db, orderId, (tx) => cancel(tx, orderId, opts));
}

async function cancel(db: AppDb, orderId: string, opts?: { actor?: string; note?: string }) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) {
    return { ok: false as const, message: "订单不存在" };
  }
  const actor = opts?.actor || currentActor();
  const note = opts?.note?.trim() || "整单取消，无剩余交付";
  const now = new Date();

  const before = await db.select({ id: orderItems.id }).from(orderItems).where(and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, true)));
  const stopped = await db
    .update(orderItems)
    .set({ cancelled: true })
    .where(and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, false)))
    .returning({ id: orderItems.id });
  await db.update(orders).set({ status: CANCELLED }).where(eq(orders.id, orderId));

  const linked = await db
    .select({ pkg: packages })
    .from(orderPackages)
    .innerJoin(packages, eq(orderPackages.packageId, packages.id))
    .where(eq(orderPackages.orderId, orderId));

  const live = linked.map((l) => l.pkg).filter((x) => x.stage !== "cancelled");
  const shared = await heldLive(db, live.map((x) => x.id), [orderId]);
  const stopping = live.filter((x) => !shared.has(x.id));

  // 先记下是人取消的：下面每取消一个包裹都会重算状态，还有包裹在路上时，会当成信取消错了又恢复
  await db.insert(auditLogs).values({
    actor,
    action: "order.cancel",
    objectType: "order",
    objectId: orderId,
    summary: note,
    diff: {
      status: CANCELLED,
      packagesCancelled: stopping.length,
      // 恢复时照这个放回去
      itemIds: stopped.map((i) => i.id),
      before: before.map((i) => i.id),
      packages: stopping.map((x) => ({ id: x.id, stage: x.stage })),
      shared: [...shared],
    },
  });

  // 先都停好再写动态：写动态会重算状态，停到一半，没有商品明细的单会被算成没取消
  if (stopping.length) await db.update(packages).set({ stage: "cancelled", latestSummary: note, updatedAt: now }).where(inArray(packages.id, stopping.map((x) => x.id)));
  for (const pkg of stopping) {
    await appendPackageEvent(db, pkg.id, {
      occurredAt: now.toISOString(),
      summary: note,
      eventType: "user_cancel",
      isUserConfirmed: true,
    });
  }

  const status = await refreshOrderStatus(db, orderId);
  return { ok: true as const, status, orderId };
}

/** Human confirm that expected shipments are complete → may close as 已签收. */
export function confirmOrderFulfillment(db: AppDb, orderId: string, opts?: { actor?: string; note?: string }) {
  return withOrder(db, orderId, (tx) => confirmFulfillment(tx, orderId, opts));
}

async function confirmFulfillment(db: AppDb, orderId: string, opts?: { actor?: string; note?: string }) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) {
    return { ok: false as const, message: "订单不存在" };
  }
  const actor = opts?.actor || currentActor();
  const now = new Date();
  await db
    .update(orders)
    .set({
      fulfillmentConfirmedAt: now,
      fulfillmentConfirmedBy: actor,
      updatedAt: now,
    })
    .where(eq(orders.id, orderId));

  const status = await refreshOrderStatus(db, orderId);
  await db.insert(auditLogs).values({
    actor,
    action: "order.fulfillment_confirm",
    objectType: "order",
    objectId: orderId,
    summary: opts?.note?.trim()
      ? `确认履约已齐：${opts.note.trim()}`
      : "确认履约已齐（覆盖门闩放行）",
    diff: {
      fulfillmentConfirmedAt: now.toISOString(),
      status,
    },
  });
  await enqueueNotionMirrorJob(db, orderId);
  const [fresh] = await db.select().from(orders).where(eq(orders.id, orderId));
  return { ok: true as const, order: fresh, status };
}

/** §5.4: clear human fulfillment confirmation and recompute. */
export function undoConfirmOrderFulfillment(db: AppDb, orderId: string, opts?: { actor?: string; note?: string }) {
  return withOrder(db, orderId, (tx) => undoFulfillment(tx, orderId, opts));
}

async function undoFulfillment(db: AppDb, orderId: string, opts?: { actor?: string; note?: string }) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) {
    return { ok: false as const, message: "订单不存在" };
  }
  if (!order.fulfillmentConfirmedAt) {
    return {
      ok: false as const,
      message: "订单尚未确认履约覆盖",
    };
  }
  const actor = opts?.actor || currentActor();
  const now = new Date();
  await db
    .update(orders)
    .set({
      fulfillmentConfirmedAt: null,
      fulfillmentConfirmedBy: null,
      updatedAt: now,
    })
    .where(eq(orders.id, orderId));

  const status = await refreshOrderStatus(db, orderId);
  await db.insert(auditLogs).values({
    actor,
    action: "order.fulfillment_confirm_undo",
    objectType: "order",
    objectId: orderId,
    summary: opts?.note?.trim()
      ? `撤销履约确认：${opts.note.trim()}`
      : "撤销履约覆盖确认",
    diff: {
      previousConfirmedAt: order.fulfillmentConfirmedAt?.toISOString?.()
        ? order.fulfillmentConfirmedAt.toISOString()
        : String(order.fulfillmentConfirmedAt),
      previousConfirmedBy: order.fulfillmentConfirmedBy,
      status,
    },
  });
  await enqueueNotionMirrorJob(db, orderId);
  const [fresh] = await db.select().from(orders).where(eq(orders.id, orderId));
  return { ok: true as const, order: fresh, status };
}
