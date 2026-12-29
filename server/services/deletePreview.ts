/** 删运单之前先看一眼：会不会整单删掉、包裹上记着多少钱。只读，和 trash.ts 的 deleteShipments 按同样的算法。 */
import { and, eq, inArray } from "drizzle-orm";
import { sumFees, type DeletePreview } from "../../shared/domain/deletePreview.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import { foldRepeats } from "../../shared/domain/stock.ts";
import type { AppDb } from "../db/client.ts";
import { costEntries, orderItems, orderPackages } from "../db/schema.ts";
import { withBoxes } from "./orders/boxes.ts";
import { isUuid, TRASH_BATCH_MAX, type TrashTarget } from "./trash.ts";

export async function previewDelete(db: AppDb, targets: readonly TrashTarget[]): Promise<{ ok: true; preview: DeletePreview } | { ok: false; message: string }> {
  if (!targets.length || targets.length > TRASH_BATCH_MAX || !targets.every((t) => t && isUuid(t.orderId) && (t.packageId == null || isUuid(t.packageId)))) return { ok: false, message: "运单编号不对" };
  const orderIds = [...new Set(targets.map((t) => t.orderId))];
  const links = groupMap(await db.select({ orderId: orderPackages.orderId, packageId: orderPackages.packageId }).from(orderPackages).where(inArray(orderPackages.orderId, orderIds)), (l) => l.orderId);
  const picked = groupMap(targets, (t) => t.orderId);
  const whole: string[] = [];
  /** 订单还在的：这一单要删哪几个包裹 */
  const parts = new Map<string, string[]>();
  for (const orderId of orderIds) {
    const has = (links.get(orderId) ?? []).map((l) => l.packageId);
    const goes = has.filter((id) => picked.get(orderId)!.some((t) => t.packageId === id));
    if (goes.length === has.length) whole.push(orderId);
    else if (goes.length) parts.set(orderId, goes);
  }
  const orders = whole.length;
  const items = orders ? await withBoxes(db, await db.select().from(orderItems).where(and(inArray(orderItems.orderId, whole), eq(orderItems.cancelled, false)))) : [];
  // 重复读出来的几行只算一份，和库存里的件数一样
  const pieces = [...groupMap(items, (i) => i.orderId).values()].flatMap((own) => foldRepeats(own)).reduce((n, i) => n + i.quantity, 0);
  const boxes = [...new Set([...parts.values()].flat())];
  if (!boxes.length) return { ok: true, preview: { orders, pieces, fees: [] } };

  // 还挂在别的单上的包裹不会删，上面的费用也不动
  const shared = new Set((await db.select({ orderId: orderPackages.orderId, packageId: orderPackages.packageId }).from(orderPackages).where(inArray(orderPackages.packageId, boxes))).filter((l) => !parts.get(l.orderId)?.includes(l.packageId)).map((l) => l.packageId));
  const gone = boxes.filter((id) => !shared.has(id));
  const fees = gone.length ? await db.select().from(costEntries).where(and(eq(costEntries.scopeType, "package"), inArray(costEntries.scopeId, gone))) : [];
  return { ok: true, preview: { orders, pieces, fees: sumFees(fees) } };
}
