/**
 * §5.2 item ↔ package quantity allocations for fulfillment coverage.
 */
import { currentActor } from "../identity.ts";
import { eq, inArray, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  orderItemAllocations,
  orderItems,
  orderPackages,
  packages,
} from "../db/schema.ts";
import { refreshOrderStatus } from "./orders.ts";

export async function listAllocationsForOrder(db: AppDb, orderId: string) {
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));
  if (!items.length) return [];
  const itemIds = items.map((it) => it.id);
  const rows = await db
    .select({
      orderItemId: orderItemAllocations.orderItemId,
      packageId: orderItemAllocations.packageId,
      quantity: orderItemAllocations.quantity,
      itemName: orderItems.name,
      itemQuantity: orderItems.quantity,
      itemCancelled: orderItems.cancelled,
      packageStage: packages.stage,
      trackingNo: packages.trackingNo,
    })
    .from(orderItemAllocations)
    .innerJoin(
      orderItems,
      eq(orderItemAllocations.orderItemId, orderItems.id),
    )
    .innerJoin(packages, eq(orderItemAllocations.packageId, packages.id))
    .where(inArray(orderItemAllocations.orderItemId, itemIds));
  return rows;
}

export async function replaceOrderAllocations(
  db: AppDb,
  orderId: string,
  input: {
    allocations: Array<{
      orderItemId: string;
      packageId: string;
      quantity: number;
    }>;
    actor?: string;
  },
) {
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));
  if (!items.length) {
    return { ok: false as const, message: "订单无商品明细，无法分配" };
  }
  const itemById = new Map(items.map((it) => [it.id, it]));
  const linked = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.orderId, orderId));
  const linkedPkg = new Set(linked.map((l) => l.packageId));

  const cleaned: Array<{
    orderItemId: string;
    packageId: string;
    quantity: number;
  }> = [];
  for (const row of input.allocations || []) {
    const orderItemId = String(row.orderItemId || "").trim();
    const packageId = String(row.packageId || "").trim();
    const quantity = Math.floor(Number(row.quantity));
    if (!orderItemId || !packageId || !Number.isFinite(quantity) || quantity <= 0) {
      return { ok: false as const, message: "分配行无效（需 item/package/正整数数量）" };
    }
    if (!itemById.has(orderItemId)) {
      return { ok: false as const, message: "商品不属于该订单" };
    }
    if (!linkedPkg.has(packageId)) {
      return { ok: false as const, message: "包裹未关联到该订单" };
    }
    cleaned.push({ orderItemId, packageId, quantity });
  }

  // Cap: sum allocated per item ≤ item.quantity (non-cancelled).
  const byItem = new Map<string, number>();
  for (const row of cleaned) {
    byItem.set(row.orderItemId, (byItem.get(row.orderItemId) || 0) + row.quantity);
  }
  for (const [itemId, sum] of byItem) {
    const item = itemById.get(itemId)!;
    if (item.cancelled) {
      return { ok: false as const, message: "已取消明细不能分配" };
    }
    if (sum > item.quantity) {
      return {
        ok: false as const,
        message: `明细「${item.name}」分配 ${sum} 超过应交付 ${item.quantity}`,
      };
    }
  }

  const actor = input.actor || currentActor();
  const itemIds = items.map((it) => it.id);

  // Serialize replace per order to avoid delete/insert races under concurrency.
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from orders where id = ${orderId} for update`,
    );
    if (itemIds.length) {
      await tx
        .delete(orderItemAllocations)
        .where(inArray(orderItemAllocations.orderItemId, itemIds));
    }
    if (cleaned.length) {
      await tx.insert(orderItemAllocations).values(cleaned);
    }
    await tx.insert(auditLogs).values({
      actor,
      action: "order.allocations_replace",
      objectType: "order",
      objectId: orderId,
      summary: `更新商品分配 ${cleaned.length} 行`,
      diff: { allocations: cleaned },
    });
  });

  const status = await refreshOrderStatus(db, orderId);
  return {
    ok: true as const,
    status,
    allocations: await listAllocationsForOrder(db, orderId),
  };
}
