/**
 * G3 §10.5 reconciliation report + release gate for an import batch.
 */
import { currentActor } from "../identity.ts";
import { count, eq, ne } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  importBatches,
  orders,
  packages,
  reviewItems,
} from "../db/schema.ts";
import {
  computeLedgerDigest,
  listImportBatchItems,
} from "./importBatches.ts";
import { isWriteFrozen, readWriteFreeze, unfreezeWrites } from "./writeFreeze.ts";

export type ReconcileReport = {
  batchId: string;
  batchStatus: string;
  inputCoverage: {
    total: number;
    planned: number;
    processing: number;
    committed: number;
    skipped: number;
    failed: number;
    unexplained: number;
  };
  quantityExplained: boolean;
  openReviewItems: number;
  orderCount: number;
  packageCount: number;
  ledgerDigestNow: string;
  ledgerDigestAtPreview: string;
  digestDrift: boolean;
  writeFrozen: boolean;
  freeze: ReturnType<typeof readWriteFreeze>;
  reconciledAt: string | null;
  reconciledBy: string | null;
  releasedAt: string | null;
  readyToRelease: boolean;
  blockers: string[];
};

export async function buildImportReconcileReport(
  db: AppDb,
  batchId: string,
): Promise<{ ok: true; report: ReconcileReport } | { ok: false; message: string }> {
  const [batch] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId));
  if (!batch) return { ok: false, message: "导入批次不存在" };

  const items = await listImportBatchItems(db, batchId);
  const tallies = {
    planned: 0,
    processing: 0,
    committed: 0,
    skipped: 0,
    failed: 0,
    other: 0,
  };
  for (const item of items) {
    if (item.status === "planned") tallies.planned += 1;
    else if (item.status === "processing") tallies.processing += 1;
    else if (item.status === "committed") tallies.committed += 1;
    else if (item.status === "skipped") tallies.skipped += 1;
    else if (item.status === "failed") tallies.failed += 1;
    else tallies.other += 1;
  }

  const total = items.length;
  const explained =
    tallies.planned +
    tallies.processing +
    tallies.committed +
    tallies.skipped +
    tallies.failed;
  const unexplained = total - explained + tallies.other;

  const [reviewRow] = await db
    .select({ n: count() })
    .from(reviewItems)
    .where(ne(reviewItems.status, "resolved"));
  const [orderRow] = await db.select({ n: count() }).from(orders);
  const [pkgRow] = await db.select({ n: count() }).from(packages);

  const ledgerDigestNow = await computeLedgerDigest(db);
  const summary =
    typeof batch.summary === "object" && batch.summary
      ? (batch.summary as Record<string, unknown>)
      : {};
  const reconciledAt =
    typeof summary.reconciledAt === "string" ? summary.reconciledAt : null;
  const reconciledBy =
    typeof summary.reconciledBy === "string" ? summary.reconciledBy : null;
  const releasedAt =
    typeof summary.releasedAt === "string" ? summary.releasedAt : null;

  const blockers: string[] = [];
  if (batch.status !== "committed") {
    blockers.push(`批次状态为 ${batch.status}，须先完成提交`);
  }
  if (tallies.planned > 0 || tallies.processing > 0) {
    blockers.push("仍有未处理行（planned/processing）");
  }
  if (tallies.failed > 0) {
    blockers.push(`${tallies.failed} 行失败，须处理或明确忽略`);
  }
  if (unexplained > 0) {
    blockers.push(`${unexplained} 行状态无法解释`);
  }

  const report: ReconcileReport = {
    batchId,
    batchStatus: batch.status,
    inputCoverage: {
      total,
      planned: tallies.planned,
      processing: tallies.processing,
      committed: tallies.committed,
      skipped: tallies.skipped,
      failed: tallies.failed,
      unexplained,
    },
    quantityExplained: unexplained === 0 && total === explained - tallies.other,
    openReviewItems: Number(reviewRow?.n || 0),
    orderCount: Number(orderRow?.n || 0),
    packageCount: Number(pkgRow?.n || 0),
    ledgerDigestNow,
    ledgerDigestAtPreview: batch.ledgerDigest,
    digestDrift: ledgerDigestNow !== batch.ledgerDigest,
    writeFrozen: isWriteFrozen(),
    freeze: readWriteFreeze(),
    reconciledAt,
    reconciledBy,
    releasedAt,
    readyToRelease: blockers.length === 0,
    blockers,
  };

  return { ok: true, report };
}

export async function approveImportReconcile(
  db: AppDb,
  batchId: string,
  opts?: { actor?: string; force?: boolean },
) {
  const built = await buildImportReconcileReport(db, batchId);
  if (!built.ok) return built;
  const { report } = built;
  if (!report.readyToRelease && !opts?.force) {
    return {
      ok: false as const,
      conflict: "reconcile_blocked" as const,
      message: `对账未通过：${report.blockers.join("；")}`,
      report,
    };
  }

  const actor = opts?.actor || currentActor();
  const now = new Date().toISOString();
  const [batch] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId));
  if (!batch) return { ok: false as const, message: "导入批次不存在" };

  const prev =
    typeof batch.summary === "object" && batch.summary
      ? (batch.summary as Record<string, unknown>)
      : {};
  const summary = {
    ...prev,
    reconciledAt: now,
    reconciledBy: actor,
    reconcile: {
      inputCoverage: report.inputCoverage,
      orderCount: report.orderCount,
      packageCount: report.packageCount,
      openReviewItems: report.openReviewItems,
      ledgerDigestNow: report.ledgerDigestNow,
      at: now,
    },
  };

  const [fresh] = await db
    .update(importBatches)
    .set({ summary, updatedAt: new Date() })
    .where(eq(importBatches.id, batchId))
    .returning();

  await db.insert(auditLogs).values({
    actor,
    action: "import.reconcile",
    objectType: "import_batch",
    objectId: batchId,
    summary: `导入对账通过：committed=${report.inputCoverage.committed} skipped=${report.inputCoverage.skipped}`,
    diff: summary.reconcile,
  });

  return {
    ok: true as const,
    batch: fresh!,
    report: {
      ...report,
      reconciledAt: now,
      reconciledBy: actor,
      readyToRelease: true,
      blockers: [] as string[],
    },
  };
}

export async function releaseImportCutover(
  db: AppDb,
  batchId: string,
  opts?: { actor?: string; unfreeze?: boolean; force?: boolean },
) {
  const built = await buildImportReconcileReport(db, batchId);
  if (!built.ok) return built;
  let report = built.report;

  if (!report.reconciledAt && !opts?.force) {
    return {
      ok: false as const,
      conflict: "not_reconciled" as const,
      message: "请先完成对账确认（POST …/reconcile）",
      report,
    };
  }

  const actor = opts?.actor || currentActor();
  const now = new Date().toISOString();
  const [batch] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId));
  if (!batch) return { ok: false as const, message: "导入批次不存在" };

  const prev =
    typeof batch.summary === "object" && batch.summary
      ? (batch.summary as Record<string, unknown>)
      : {};
  const summary = {
    ...prev,
    releasedAt: now,
    releasedBy: actor,
  };

  const [fresh] = await db
    .update(importBatches)
    .set({ summary, updatedAt: new Date() })
    .where(eq(importBatches.id, batchId))
    .returning();

  await db.insert(auditLogs).values({
    actor,
    action: "import.release",
    objectType: "import_batch",
    objectId: batchId,
    summary: `导入放行 / 读源收口标记：batch=${batchId.slice(0, 8)}`,
    diff: { releasedAt: now, unfreeze: Boolean(opts?.unfreeze) },
  });

  let unfroze = false;
  if (opts?.unfreeze) {
    unfroze = unfreezeWrites();
  }

  report = {
    ...report,
    releasedAt: now,
  };

  return {
    ok: true as const,
    batch: fresh!,
    report,
    unfroze,
  };
}

/** True when path is an import mutation allowed during write freeze (G3 §10.4). */
export function isImportFreezeExemptPath(path: string, method: string): boolean {
  if (method !== "POST") return false;
  if (path === "/api/import/preview") return true;
  if (/^\/api\/import\/batches\/[^/]+\/commit$/.test(path)) return true;
  if (/^\/api\/import\/batches\/[^/]+\/reconcile$/.test(path)) return true;
  if (/^\/api\/import\/batches\/[^/]+\/release$/.test(path)) return true;
  return false;
}
