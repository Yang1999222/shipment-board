/** 改一张单之前先锁住它再读：和合并、别的保存排队，不会读到旧样子再盖回去，也不会对着已经合掉的单报「保存成功」。 */
import { and, eq, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { deletedShipments, orders } from "../../db/schema.ts";
import { inTrash } from "../trashState.ts";

export type OrderGone = { ok: false; conflict?: "merged"; message: string };

/** 单子不在了：是刚被合掉的，说清楚。 */
export async function orderGone(db: AppDb, orderId: string): Promise<OrderGone> {
  const [into] = await db
    .select({ id: deletedShipments.id })
    .from(deletedShipments)
    .where(and(eq(deletedShipments.orderId, orderId), inTrash, sql`${deletedShipments.payload}->'merged' IS NOT NULL`))
    .limit(1);
  return into ? { ok: false, conflict: "merged", message: "这一单刚被合并到另一张，刷新看看" } : { ok: false, message: "订单不存在" };
}

/** 已经在事务里时用：锁住，在就返回 true。 */
export async function lockOrder(tx: AppDb, orderId: string): Promise<boolean> {
  return (await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).for("update")).length > 0;
}

export async function withOrder<T>(db: AppDb, orderId: string, run: (tx: AppDb) => Promise<T>): Promise<T | OrderGone> {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    return (await lockOrder(tx, orderId)) ? run(tx) : orderGone(tx, orderId);
  });
}
