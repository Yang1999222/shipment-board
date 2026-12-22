/** 每个包裹走直邮还是转运（规则在 shared/domain/packageRoute.ts）。 */
import { eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, packages } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { mapProviderStatusToStage } from "../../src/domain/status.ts";
import { decideRoute, isCarrierFacilityText, isDirectLineCarrier, ROUTE_LABEL, type PackageRoute, type PackageRouteView } from "../../shared/domain/packageRoute.ts";
import { listPackageForwarding, type PackageForwarding } from "./forwarding.ts";

/** 库里先粗筛像「到仓」的轨迹，准不准由 mapProviderStatusToStage 判断（和已入仓同一套规则）。 */
const WAREHOUSE_HINT = "(仓|入库|可进行集运|warehouse|depot)";

/** 手动指定过转运商（包括「其他」）也算走转运。 */
function isForwarderKnown(f: PackageForwarding | undefined): boolean {
  return Boolean(f && (f.forwarder !== "other" || f.how === "manual"));
}

/** 只返回和默认值（自动判断的直邮）不同的包裹；没列出的就是直邮。 */
export async function listPackageRoutes(
  db: AppDb,
  forwarding?: Map<string, PackageForwarding>,
): Promise<Record<string, PackageRouteView>> {
  const fwd = forwarding ?? (await listPackageForwarding(db));
  const res = (await db.execute(sql`SELECT p.id, p.route, p.stage, p.carrier, p.tracking_no,
      EXISTS (SELECT 1 FROM consolidation_packages cp WHERE cp.package_id = p.id) AS consolidated,
      EXISTS (SELECT 1 FROM package_inbound pi WHERE pi.package_id = p.id AND pi.inbound_at IS NOT NULL) AS inbound,
      ev.summaries
    FROM packages p
    LEFT JOIN (
      SELECT object_id, json_agg(DISTINCT summary) AS summaries
      FROM events WHERE object_type = 'package' AND summary ~* ${WAREHOUSE_HINT}
      GROUP BY object_id
    ) ev ON ev.object_id = p.id
    -- 只取可能不是「默认直邮」的：2000 单里整表搬出来要 37 ms，绝大多数都用不上
    WHERE p.route IS NOT NULL OR p.stage = 'at_warehouse' OR ev.summaries IS NOT NULL
      OR p.id IN (SELECT package_id FROM consolidation_packages)
      OR p.id IN (SELECT package_id FROM package_inbound WHERE inbound_at IS NOT NULL)`)) as unknown as { rows: Record<string, unknown>[] };
  const out: Record<string, PackageRouteView> = {};
  const seen = new Set<string>();
  for (const r of res.rows) {
    const id = String(r.id);
    seen.add(id);
    const f = fwd.get(id);
    const summaries = ((typeof r.summaries === "string" ? JSON.parse(r.summaries) : r.summaries) || []) as string[];
    const byTrack =
      !isDirectLineCarrier(r.carrier as string | null, r.tracking_no as string | null) &&
      (r.stage === "at_warehouse" ||
        summaries.some((s) => !isCarrierFacilityText(s) && mapProviderStatusToStage(s) === "at_warehouse"));
    const view = decideRoute({
      manual: r.route as string | null,
      consolidated: r.consolidated === true,
      forwarderKnown: isForwarderKnown(f),
      // 手填过入仓时间的一定进过仓；轨迹和阶段要排除商家直邮专线
      warehoused: r.inbound === true || byTrack,
    });
    if (view.how !== "default") out[id] = view;
  }
  // 上面没取的包裹没有别的线索，只看认没认出转运商
  for (const [id, f] of fwd) {
    if (seen.has(id) || !isForwarderKnown(f)) continue;
    out[id] = decideRoute({ manual: null, consolidated: false, forwarderKnown: true, warehoused: false });
  }
  return out;
}

/** 手动选直邮 / 转运；null = 改回自动判断。 */
export async function setPackageRoute(db: AppDb, packageId: string, route: PackageRoute | null): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(packages)
      .set({ route, updatedAt: new Date() })
      .where(eq(packages.id, packageId))
      .returning({ id: packages.id });
    if (!row) return false;
    await tx.insert(auditLogs).values({
      actor: currentActor(),
      action: "package.route_set",
      objectType: "package",
      objectId: packageId,
      summary: route ? `到货方式设为${ROUTE_LABEL[route]}` : "到货方式改回自动判断",
      diff: { route },
    });
    return true;
  });
}
