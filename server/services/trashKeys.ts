/**
 * 恢复一张单时，它的合并键正被同号的另一张占着：先空着，原来是什么记在操作记录里（diff.heldKey）。
 * 之后每恢复一张，看看让出来了没有，让出来就补回去；还占着才继续空着。
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { sameOrderKey } from "../../shared/domain/sameOrder.ts";
import { buildMergeKey, MERGE_SEP } from "../../src/domain/mergeKey.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs, orders } from "../db/schema.ts";
import { sameNumberOrders } from "./orders/queries.ts";

/** heldKey：刚恢复的这张原来的合并键。 */
export async function refillKeys(tx: AppDb, orderId: string, heldKey: string | null): Promise<void> {
  const [back] = await tx.select().from(orders).where(eq(orders.id, orderId));
  if (!back) return;
  const ids = [...new Set([orderId, ...(await sameNumberOrders(tx, back)).map((o) => o.id)])];
  const empty = await tx.select().from(orders).where(and(inArray(orders.id, ids), isNull(orders.mergeKey))).orderBy(orders.createdAt, orders.id);
  if (!empty.length) return;
  const of = sql<string>`${auditLogs.diff}->>'orderId'`;
  const logs = await tx.select({ id: of, diff: auditLogs.diff }).from(auditLogs).where(and(eq(auditLogs.action, "shipment.restore"), inArray(of, empty.map((o) => o.id)))).orderBy(desc(auditLogs.createdAt));
  for (const o of empty) {
    const kept = logs.filter((l) => l.id === o.id).map((l) => (l.diff as { heldKey?: string | null }).heldKey);
    if (o.id === orderId) kept.unshift(heldKey);
    // 单号、平台后来改过的，旧的键不能用
    const held = kept.find((k) => {
      if (!k) return false;
      const [platform, orderNo] = k.split(MERGE_SEP);
      return o.id === orderId || sameOrderKey({ platform, orderNo }) === sameOrderKey(o);
    });
    // v3.7.0 恢复的没记原来是什么；从来没恢复过的、本来就空着的不动
    const key = held ?? (kept.length && kept.every((k) => k === undefined) ? buildMergeKey(o) : null);
    if (!key || (await tx.select({ id: orders.id }).from(orders).where(eq(orders.mergeKey, key))).length) continue;
    await tx.update(orders).set({ mergeKey: key }).where(eq(orders.id, o.id));
  }
}
