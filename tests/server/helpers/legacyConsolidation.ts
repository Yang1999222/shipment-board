/**
 * v3 以前的合箱：另建一个「出库包裹」挂到每个订单上。新代码不再这样写，
 * 但旧数据里可能有，读的一侧（订单状态、转运商、台账）还要认，所以测试留着造这种数据。
 */
import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../../../server/db/client.ts";
import { auditLogs, consolidationPackages, consolidations, orderPackages, packages } from "../../../server/db/schema.ts";
import { refreshOrderStatus } from "../../../server/services/orders.ts";

const asStage = (raw?: string | null) => raw || "in_transit";
const currentActor = () => "test";

export async function createConsolidation(
  db: AppDb,
  input: {
    inboundPackageIds: string[];
    outbound: {
      carrier?: string;
      trackingNo?: string;
      stage?: string;
    };
    forwarder?: string;
    consolidationNo?: string;
    warehouse?: string;
    actor?: string;
  },
) {
  const inboundIds = [
    ...new Set(
      (input.inboundPackageIds || []).map((id) => String(id).trim()).filter(Boolean),
    ),
  ];
  if (inboundIds.length < 1) {
    return { ok: false as const, message: "至少需要一个入库包裹" };
  }

  const inboundRows = await db
    .select()
    .from(packages)
    .where(inArray(packages.id, inboundIds));
  if (inboundRows.length !== inboundIds.length) {
    return { ok: false as const, message: "部分入库包裹不存在" };
  }

  const actor = input.actor || currentActor();
  const [outbound] = await db
    .insert(packages)
    .values({
      carrier: input.outbound.carrier || input.forwarder || null,
      trackingNo: input.outbound.trackingNo || null,
      stage: asStage(input.outbound.stage),
      latestSummary: "合箱出库",
    })
    .returning();
  const { ensurePackageLeg, mirrorPackageOntoOpenLeg } = await import(
    "../../../server/services/packageLegs.ts"
  );
  await ensurePackageLeg(db, outbound!.id);
  await mirrorPackageOntoOpenLeg(db, outbound!.id, {
    stage: asStage(input.outbound.stage),
    carrier: input.outbound.carrier || input.forwarder || null,
    trackingNo: input.outbound.trackingNo || null,
    latestSummary: "合箱出库",
  });

  const orderLinks = await db
    .select()
    .from(orderPackages)
    .where(inArray(orderPackages.packageId, inboundIds));
  const orderIds = [...new Set(orderLinks.map((l) => l.orderId))];
  for (const orderId of orderIds) {
    const existing = await db
      .select()
      .from(orderPackages)
      .where(
        and(
          eq(orderPackages.orderId, orderId),
          eq(orderPackages.packageId, outbound!.id),
        ),
      )
      .limit(1);
    if (existing.length) continue;
    await db.insert(orderPackages).values({
      orderId,
      packageId: outbound!.id,
      linkSource: "consolidation",
    });
  }

  const [consol] = await db
    .insert(consolidations)
    .values({
      forwarder: input.forwarder || null,
      consolidationNo: input.consolidationNo || null,
      warehouse: input.warehouse || null,
      status: "open",
    })
    .returning();

  const edgeRows = [
    ...inboundIds.map((packageId) => ({
      consolidationId: consol!.id,
      packageId,
      role: "inbound",
    })),
    {
      consolidationId: consol!.id,
      packageId: outbound!.id,
      role: "outbound",
    },
  ];
  await db.insert(consolidationPackages).values(edgeRows);

  await db.insert(auditLogs).values({
    actor,
    action: "consolidation.create",
    objectType: "consolidation",
    objectId: consol!.id,
    summary: `合箱 inbound=${inboundIds.length} outbound=${outbound!.id.slice(0, 8)}`,
    diff: {
      inboundPackageIds: inboundIds,
      outboundPackageId: outbound!.id,
      orderIds,
    },
  });

  for (const orderId of orderIds) {
    await refreshOrderStatus(db, orderId);
  }

  return {
    ok: true as const,
    consolidationId: consol!.id,
    outboundPackageId: outbound!.id,
    orderIds,
  };
}
