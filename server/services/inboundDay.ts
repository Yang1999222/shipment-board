/** 每个包裹哪天到的转运仓：手填的入仓时间优先，没有就看轨迹里第一条到仓的。 */
import { sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { shanghaiDay } from "./fxRates.ts";

export async function inboundDays(db: AppDb, packageId?: string): Promise<Map<string, string>> {
  const res = (await db.execute(sql`SELECT p.id, coalesce(pi.inbound_at, min(e.occurred_at)) AS at FROM packages p LEFT JOIN package_inbound pi ON pi.package_id = p.id
      LEFT JOIN events e ON e.object_type = 'package' AND e.object_id = p.id AND e.summary ~* '(到仓|入库|入仓|可进行集运|arrived at (the )?warehouse)'
      ${packageId ? sql`WHERE p.id = ${packageId}` : sql``} GROUP BY p.id, pi.inbound_at`)) as unknown as { rows: { id: string; at: string | Date | null }[] };
  return new Map(res.rows.filter((r) => r.at).map((r) => [String(r.id), shanghaiDay(new Date(r.at!))]));
}
