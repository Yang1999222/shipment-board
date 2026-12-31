/** 几个包裹一不一样：人在上面另外记的、里面的商品是谁分的（emptyParcel.ts、carrierSwap.ts）。 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { MailShare } from "../../../shared/domain/mailParcels.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, costEntries, packageForwarding, packageInbound, packages } from "../../db/schema.ts";

/** 人在一个包裹上另外记的 */
export type Marks = { route: string | null; forwarder: string | null; warehouse: string | null; kg: string | null; at: Date | null; fees: { kind: string; amount: string; currency: string }[] };

/** 人在这几个包裹上另外记了什么：费用（先记的在前）、到货方式、转运商、入仓重量和时间。 */
export async function marksOn(db: AppDb, ids: string[]): Promise<Map<string, Marks>> {
  const [rows, fees] = await Promise.all([
    db.select({ id: packages.id, route: packages.route, forwarder: packageForwarding.forwarder, warehouse: packageForwarding.warehouse, kg: packageInbound.weightKg, at: packageInbound.inboundAt })
      .from(packages).leftJoin(packageForwarding, eq(packageForwarding.packageId, packages.id)).leftJoin(packageInbound, eq(packageInbound.packageId, packages.id)).where(inArray(packages.id, ids)),
    db.select({ id: costEntries.scopeId, kind: costEntries.kind, amount: costEntries.amount, currency: costEntries.currency }).from(costEntries).where(and(eq(costEntries.scopeType, "package"), inArray(costEntries.scopeId, ids))).orderBy(asc(costEntries.createdAt), asc(costEntries.id)),
  ]);
  return new Map(rows.map(({ id, ...mark }) => [id, { ...mark, fees: fees.filter((f) => f.id === id).map(({ id: _, ...f }) => f) }]));
}

/** 拿来比一不一样的 */
export const marksKey = (m: Marks | undefined): string => (m ? JSON.stringify({ ...m, fees: m.fees.map((f) => `${f.kind} ${f.amount} ${f.currency}`).sort() }) : "");

/** 照信分的 */
export const MAIL_PARCELS = "order.mail_parcels";
/** 人分的：「商品分配」、导表；运单详情的「包裹和商品」，只改了价格、单号的不算 */
export const REPLACED = "order.allocations_replace";
export const PARCELS = "order.parcels";
export const spot = (s: { itemId: string; packageId: string }) => `${s.itemId}|${s.packageId}`;

/** 哪件在哪个包裹是谁分的。hand：人分过；written：照信写过的那几处（spot）。 */
export async function whoPacked(db: AppDb, orderId: string): Promise<{ hand: boolean; written: Set<string> }> {
  const logs = await db
    .select({ action: auditLogs.action, shares: sql<MailShare[] | null>`${auditLogs.diff}->'shares'`, assigned: sql<boolean>`coalesce(${auditLogs.diff}->'assigned' = 'true'::jsonb, false)` })
    .from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), inArray(auditLogs.action, [REPLACED, PARCELS, MAIL_PARCELS])));
  return {
    hand: logs.some((l) => l.action === REPLACED || (l.action === PARCELS && l.assigned)),
    written: new Set(logs.flatMap((l) => (l.action === MAIL_PARCELS ? (l.shares ?? []) : [])).map(spot)),
  };
}
