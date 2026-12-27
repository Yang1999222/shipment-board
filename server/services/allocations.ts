/**
 * §5.2 item ↔ package quantity allocations for fulfillment coverage.
 */
import { currentActor } from "../identity.ts";
import { eq, inArray } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  orderItemAllocations,
  orderItems,
  orderPackages,
  packages,
} from "../db/schema.ts";
import { refreshOrderStatus } from "./orders.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import { foldRepeats } from "../../shared/domain/stock.ts";
import { clearApart, markSplit, moveUnits, withBoxes } from "./orders/boxes.ts";
import { noteOrderListChange } from "./orders/listSnapshot.ts";
import { withOrder } from "./orders/lock.ts";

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

type AllocationInput = { allocations: Array<{ orderItemId: string; packageId: string; quantity: number }>; actor?: string };

/** 锁住这张单再核对再换：两边同时保存、正好在合并，都排队。 */
export function replaceOrderAllocations(db: AppDb, orderId: string, input: AllocationInput) {
  return withOrder(db, orderId, (tx) => replaceAllocations(tx, orderId, input));
}

async function replaceAllocations(db: AppDb, orderId: string, input: AllocationInput) {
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
    // 同一样、同一个包裹写了两行的，合成一行
    const same = cleaned.find((c) => c.orderItemId === orderItemId && c.packageId === packageId);
    if (same) same.quantity += quantity;
    else cleaned.push({ orderItemId, packageId, quantity });
  }

  const itemIds = items.map((it) => it.id);
  const before = await db.select().from(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, itemIds));
  const text = (r: (typeof cleaned)[number]) => `${r.orderItemId}|${r.packageId}|${r.quantity}`;
  const had = new Set(before.map(text));
  // Cap: sum allocated per item ≤ item.quantity (non-cancelled). 取消之前就分好的照原样留着，不拦
  const byItem = new Map<string, number>();
  for (const row of cleaned) {
    byItem.set(row.orderItemId, (byItem.get(row.orderItemId) || 0) + row.quantity);
  }
  for (const [itemId, sum] of byItem) {
    const item = itemById.get(itemId)!;
    if (item.cancelled && cleaned.some((r) => r.orderItemId === itemId && !had.has(text(r)))) {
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
  const lines = foldRepeats(await withBoxes(db, items)).map((l) => [l.id, ...l.repeats]);
  const inBoxes = (rows: readonly (typeof cleaned)[number][], ids: readonly string[]) => new Map([...groupMap(rows.filter((r) => ids.includes(r.orderItemId)), (r) => r.packageId)].map(([id, list]) => [id, list.reduce((n, r) => n + r.quantity, 0)]));
  await moveUnits(db, lines.map((ids) => ({ ids, from: inBoxes(before, ids), to: inBoxes(cleaned, ids) })));
  await db.delete(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, itemIds));
  // 人重新分过了：同名的几行是不是分开买的，按这一份算。照原样保存的不算
  if (cleaned.length !== before.length || !cleaned.every((r) => had.has(text(r)))) await clearApart(db, orderId);
  if (cleaned.length) await db.insert(orderItemAllocations).values(cleaned);
  else if (before.length) await markSplit(db, orderId);
  await noteOrderListChange(db, [orderId]);
  await db.insert(auditLogs).values({
    actor,
    action: "order.allocations_replace",
    objectType: "order",
    objectId: orderId,
    summary: `更新商品分配 ${cleaned.length} 行`,
    diff: { allocations: cleaned },
  });

  const status = await refreshOrderStatus(db, orderId);
  return {
    ok: true as const,
    status,
    allocations: await listAllocationsForOrder(db, orderId),
  };
}
