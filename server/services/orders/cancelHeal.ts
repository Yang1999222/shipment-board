/**
 * 启动时补算（v3.7.1）：信取消过、单上却有了在路上或已签收包裹的单。
 *
 * 退回 v3.7.0 用一阵再升回来就会有：那边来了发货信，只挂上包裹，单还是「已取消」，库存里也没有它。
 * 只挑这几张；人取消的、包裹没发出的、和别的单共用的，一行都不写。恢复了就不再是「已取消」，下次启动挑不到它。
 */
import { and, eq, exists, inArray } from "drizzle-orm";
import { STAGE_RANK } from "../../../src/domain/status.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderPackages, orders, packages } from "../../db/schema.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import { backByPackage, CANCELLED, onTheWay, settleSummary } from "./mailCancel.ts";

/** 返回恢复了几单。一张出错只跳过这一张，下次启动再试。 */
export async function healShippedCancelled(db: AppDb, onEach?: (orderId: string) => void): Promise<number> {
  // 合并过的，取消可能记在合掉的那张名下；是不是信取消的，backByPackage 会再看
  const byMail = db.select({ id: auditLogs.id }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orders.id), inArray(auditLogs.action, ["order.mail_cancel", "order.merge"])));
  const rows = await db.select({ orderId: orders.id, packageId: packages.id }).from(orders)
    .innerJoin(orderPackages, eq(orderPackages.orderId, orders.id)).innerJoin(packages, eq(packages.id, orderPackages.packageId))
    .where(and(eq(orders.status, CANCELLED), inArray(packages.stage, Object.keys(STAGE_RANK).filter(onTheWay)), exists(byMail)));
  const moving = new Map<string, string[]>();
  for (const r of rows) moving.set(r.orderId, [...(moving.get(r.orderId) ?? []), r.packageId]);
  let healed = 0;
  for (const [orderId, boxes] of moving) {
    try {
      const back = await withOrder(db, orderId, async (tx) => {
        onEach?.(orderId);
        if (!(await backByPackage(tx, orderId, boxes))) return false;
        await settleSummary(tx, orderId, await refreshOrderStatus(tx, orderId));
        await enqueueNotionMirrorJob(tx, orderId);
        return true;
      });
      if (back === true) healed++;
    } catch (err) {
      console.warn("[订单] 有一单取消后又发货了，没补算成，下次启动再试：", err instanceof Error ? err.message : err);
    }
  }
  return healed;
}
