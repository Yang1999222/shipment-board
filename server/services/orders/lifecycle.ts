/** orders · lifecycle (split from server/services/orders.ts). */
import { currentActor } from "../../identity.ts";
import { selectPackagesForFinalDelivery } from "../../../src/domain/consolidation.ts";
import { recomputeOrderStatus } from "../../../src/domain/status.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, consolidationPackages, orderItemAllocations, orderItems, orderPackages, orders, packages } from "../../db/schema.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { and, eq, inArray, ne } from "drizzle-orm";
import { withBoxes } from "./boxes.ts";
import { withOrder } from "./lock.ts";
import { backByPackage, CANCELLED, cancelState, onlyInStatus, onTheWay, settleSummary } from "./mailCancel.ts";
import { appendPackageEvent } from "./packageOps.ts";
import { stageToPackageView } from "./queries.ts";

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
  const pkgIds = views.map((v) => v.id);
  // Load full consolidation graphs (not only edges whose package is on this order),
  // otherwise multi-order 合箱 under-weights the shared outbound (stress/T09).
  let edges: (typeof consolidationPackages.$inferSelect)[] = [];
  if (pkgIds.length) {
    const partial = await db
      .select()
      .from(consolidationPackages)
      .where(inArray(consolidationPackages.packageId, pkgIds));
    const consolIds = [
      ...new Set(partial.map((e) => e.consolidationId)),
    ];
    edges = consolIds.length
      ? await db
          .select()
          .from(consolidationPackages)
          .where(inArray(consolidationPackages.consolidationId, consolIds))
      : [];
  }
  // T09: inbound members of a consolidation with outbound do not count for final delivery.
  const forFinal = selectPackagesForFinalDelivery(views, edges);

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
  const allocations =
    allocRows.length > 0
      ? allocRows.map((a) => {
          const stage = stageByPkg.get(a.packageId) || "unknown";
          return {
            packageId: a.packageId,
            quantity: a.quantity,
            delivered: stage === "delivered",
            cancelled: stage === "cancelled",
          };
        })
      : undefined;

  // Empty item rows = legacy "no manifesto" (omit), not quantityUnknown ([]).
  // 同名重复的几行只算一份，不然只买一件的单签收了还是「部分签收」
  // 没有商品明细的单取消时，和别的单共用的包裹没跟着取消，不算它
  const shared = order?.status === CANCELLED && !items.length && views.some((v) => v.stage !== "cancelled") ? (await cancelState(db, orderId)).shared : new Set<string>();
  const bareCancelled = onlyInStatus(order?.status, items, views.filter((v) => !shared.has(v.id)).map((v) => v.stage));
  const status = bareCancelled ? CANCELLED : recomputeOrderStatus(forFinal, {
    items: items.length
      ? foldRepeats(await withBoxes(db, items)).map((it) => ({
          quantity: it.quantity,
          cancelled: Boolean(it.cancelled),
        }))
      : undefined,
    shipmentsCompleteConfirmed: Boolean(order?.fulfillmentConfirmedAt),
    allocations,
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
  const shared = new Set(live.length ? (await db.select({ id: orderPackages.packageId }).from(orderPackages).innerJoin(orders, eq(orders.id, orderPackages.orderId))
    .where(and(inArray(orderPackages.packageId, live.map((x) => x.id)), ne(orders.id, orderId), ne(orders.status, CANCELLED)))).map((r) => r.id) : []);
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

  for (const pkg of stopping) {
    await db
      .update(packages)
      .set({
        stage: "cancelled",
        latestSummary: note,
        updatedAt: now,
      })
      .where(eq(packages.id, pkg.id));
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
