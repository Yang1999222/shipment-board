/**
 * T09 consolidations: 合箱 (N→1) and 拆箱 (1→M) via inbound/outbound roles.
 */
import { currentActor } from "../identity.ts";
import { and, eq, inArray } from "drizzle-orm";
import type { PackageStage } from "../../src/domain/types.ts";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  consolidationPackages,
  consolidations,
  orderPackages,
  packages,
} from "../db/schema.ts";
import { refreshOrderStatus } from "./orders.ts";

const STAGES: PackageStage[] = [
  "pending_ship",
  "in_transit",
  "awaiting_pickup",
  "at_warehouse",
  "delivered",
  "cancelled",
  "unknown",
];

function asStage(raw?: string | null): PackageStage {
  if (raw && (STAGES as string[]).includes(raw)) return raw as PackageStage;
  return "in_transit";
}

export async function listConsolidationEdgesForPackages(
  db: AppDb,
  packageIds: string[],
) {
  if (!packageIds.length) return [];
  return db
    .select()
    .from(consolidationPackages)
    .where(inArray(consolidationPackages.packageId, packageIds));
}

export async function getConsolidation(db: AppDb, id: string) {
  const [row] = await db
    .select()
    .from(consolidations)
    .where(eq(consolidations.id, id));
  if (!row) return null;
  const links = await db
    .select()
    .from(consolidationPackages)
    .where(eq(consolidationPackages.consolidationId, id));
  return { consolidation: row, packages: links };
}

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
    "./packageLegs.ts"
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

/**
 * T09 拆箱: one parent package → multiple outbound parts.
 * Parent becomes inbound (omitted from final delivery); parts are outbound.
 */
export async function createSplit(
  db: AppDb,
  input: {
    parentPackageId: string;
    parts: Array<{
      carrier?: string;
      trackingNo?: string;
      stage?: string;
    }>;
    forwarder?: string;
    consolidationNo?: string;
    warehouse?: string;
    actor?: string;
  },
) {
  const parentId = String(input.parentPackageId || "").trim();
  if (!parentId) {
    return { ok: false as const, message: "parentPackageId 必填" };
  }
  const partSpecs = Array.isArray(input.parts) ? input.parts : [];
  if (partSpecs.length < 2) {
    return { ok: false as const, message: "拆箱至少需要两个出库包裹" };
  }

  const [parent] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, parentId));
  if (!parent) {
    return { ok: false as const, message: "母包裹不存在" };
  }

  // Reject if parent is already an outbound of another consolidation (cycle / re-split guard).
  const parentAsOutbound = await db
    .select()
    .from(consolidationPackages)
    .where(
      and(
        eq(consolidationPackages.packageId, parentId),
        eq(consolidationPackages.role, "outbound"),
      ),
    )
    .limit(1);
  if (parentAsOutbound.length) {
    return {
      ok: false as const,
      message: "母包裹已是合箱出库件，请对入库件拆箱或新建拆箱",
    };
  }

  const actor = input.actor || currentActor();
  const outboundIds: string[] = [];
  for (const part of partSpecs) {
    const [child] = await db
      .insert(packages)
      .values({
        carrier: part.carrier || parent.carrier || input.forwarder || null,
        trackingNo: part.trackingNo || null,
        stage: asStage(part.stage),
        latestSummary: "拆箱出库",
      })
      .returning();
    outboundIds.push(child!.id);
    const { ensurePackageLeg, mirrorPackageOntoOpenLeg } = await import(
      "./packageLegs.ts"
    );
    await ensurePackageLeg(db, child!.id);
    await mirrorPackageOntoOpenLeg(db, child!.id, {
      stage: asStage(part.stage),
      carrier: part.carrier || parent.carrier || input.forwarder || null,
      trackingNo: part.trackingNo || null,
      latestSummary: "拆箱出库",
    });
  }

  const orderLinks = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, parentId));
  const orderIds = [...new Set(orderLinks.map((l) => l.orderId))];
  for (const orderId of orderIds) {
    for (const outboundId of outboundIds) {
      const existing = await db
        .select()
        .from(orderPackages)
        .where(
          and(
            eq(orderPackages.orderId, orderId),
            eq(orderPackages.packageId, outboundId),
          ),
        )
        .limit(1);
      if (existing.length) continue;
      await db.insert(orderPackages).values({
        orderId,
        packageId: outboundId,
        linkSource: "split",
      });
    }
  }

  const [consol] = await db
    .insert(consolidations)
    .values({
      forwarder: input.forwarder || null,
      consolidationNo: input.consolidationNo || null,
      warehouse: input.warehouse || null,
      status: "split",
    })
    .returning();

  await db.insert(consolidationPackages).values([
    {
      consolidationId: consol!.id,
      packageId: parentId,
      role: "inbound",
    },
    ...outboundIds.map((packageId) => ({
      consolidationId: consol!.id,
      packageId,
      role: "outbound",
    })),
  ]);

  await db.insert(auditLogs).values({
    actor,
    action: "consolidation.split",
    objectType: "consolidation",
    objectId: consol!.id,
    summary: `拆箱 parent=${parentId.slice(0, 8)} parts=${outboundIds.length}`,
    diff: {
      parentPackageId: parentId,
      outboundPackageIds: outboundIds,
      orderIds,
    },
  });

  for (const orderId of orderIds) {
    await refreshOrderStatus(db, orderId);
  }

  return {
    ok: true as const,
    consolidationId: consol!.id,
    parentPackageId: parentId,
    outboundPackageIds: outboundIds,
    orderIds,
  };
}
