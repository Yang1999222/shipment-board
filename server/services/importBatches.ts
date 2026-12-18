/**
 * G2 import closed loop: preview → commit with ledger digest + per-row resume (T12).
 * Concurrent commits use a batch lease; lost responses replay via idempotency key.
 */
import { currentActor } from "../identity.ts";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, lt, or, sql } from "drizzle-orm";
import { buildMergeKey } from "../../src/domain/mergeKey.ts";
import type { SnapshotShipmentLike } from "../../src/domain/notionMirror.ts";
import { snapshotShipmentToFlat } from "../../src/domain/notionMirror.ts";
import {
  classifyLedgerCandidate,
  summarizeLedgerMigrate,
  type LedgerCandidate,
} from "../../src/lib/ledgerMigrate.ts";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  importBatchItems,
  importBatches,
  orders,
} from "../db/schema.ts";
import { createOrder, listOrders } from "./orders.ts";
import {
  classifySnapshotAgainstLedger,
  loadSnapshotShipments,
} from "./snapshotStore.ts";

/** Default commit lease TTL (ms). Expired leases can be stolen to unblock crashes. */
export const IMPORT_COMMIT_LEASE_MS = 60_000;

export async function computeLedgerDigest(db: AppDb): Promise<string> {
  const rows = await db
    .select({ id: orders.id, rowVersion: orders.rowVersion })
    .from(orders)
    .orderBy(asc(orders.id));
  const material = rows.map((r) => `${r.id}:${r.rowVersion}`).join("|");
  return createHash("sha256")
    .update(`${rows.length}|${material}`)
    .digest("hex")
    .slice(0, 24);
}

function inputDigestFromKeys(keys: string[]): string {
  const material = [...keys].sort().join("|");
  return createHash("sha256").update(material).digest("hex").slice(0, 24);
}

function statusToStage(status?: string | null) {
  if (status === "已签收") return "delivered" as const;
  if (status === "待集运") return "at_warehouse" as const;
  if (status === "待取件") return "awaiting_pickup" as const;
  if (status === "运输中") return "in_transit" as const;
  if (status === "待发货") return "pending_ship" as const;
  if (status === "已取消") return "cancelled" as const;
  return "in_transit" as const;
}

export async function previewSnapshotImport(
  db: AppDb,
  opts?: { actor?: string },
) {
  const trial = await classifySnapshotAgainstLedger(db);
  if (!trial.ok) return trial;

  const shipments = await loadSnapshotShipments();
  const byId = new Map<string, SnapshotShipmentLike>();
  for (const s of shipments) {
    const key = s.pageId || s.id;
    if (key) byId.set(key, s);
  }

  const ledgerDigest = await computeLedgerDigest(db);
  const keys = trial.rows.map((r) => r.id);
  const digest = inputDigestFromKeys(keys);
  const summary = {
    ...trial.summary,
    asOfLabel: trial.asOfLabel,
    syncedAt: trial.syncedAt,
  };

  const [batch] = await db
    .insert(importBatches)
    .values({
      sourceKind: "notion_snapshot",
      inputDigest: digest,
      ledgerDigest,
      status: "previewed",
      summary,
    })
    .returning();

  for (const row of trial.rows) {
    const shipment = byId.get(row.id);
    const plannedAction =
      row.bucket === "create"
        ? "create"
        : row.bucket === "matched"
          ? "matched"
          : "conflict";
    await db.insert(importBatchItems).values({
      batchId: batch!.id,
      sourceKey: row.id,
      plannedAction,
      status: "planned",
      reason: row.reason,
      targetOrderId: row.matchedOrderId,
      payload: shipment
        ? {
            shipment,
            flat: snapshotShipmentToFlat(shipment),
          }
        : { id: row.id },
    });
  }

  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "import.preview",
    objectType: "import_batch",
    objectId: batch!.id,
    summary: `导入预演 notion_snapshot：create=${summary.create} matched=${summary.matched} conflict=${summary.conflict}`,
    diff: { ledgerDigest, inputDigest: digest, summary },
  });

  const items = await listImportBatchItems(db, batch!.id);
  return {
    ok: true as const,
    batch,
    items,
    ledgerDigest,
    inputDigest: digest,
    summary,
  };
}

/** Client-uploaded localStorage drafts → import_batches (G3 local_packages source). */
export type LocalPackageImportInput = {
  id: string;
  platform?: string;
  orderNo?: string;
  trackingNo?: string;
  carrier?: string;
  itemNote?: string;
  status?: string;
  currency?: string;
  amount?: string;
  orderedAt?: string;
  eta?: string;
};

export async function previewLocalPackagesImport(
  db: AppDb,
  packages: LocalPackageImportInput[],
  opts?: { actor?: string },
) {
  if (!Array.isArray(packages) || packages.length === 0) {
    return { ok: false as const, message: "本机草稿列表为空" };
  }

  const serverOrders = await listOrders(db);
  const server: LedgerCandidate[] = serverOrders.map((o) => ({
    id: o.id,
    platform: o.platform,
    orderNo: o.orderNo,
    mergeKey: o.mergeKey,
    trackingNo: o.packages?.find((p) => p.trackingNo)?.trackingNo || null,
  }));

  const rows = packages.map((p) => {
    const platform = p.platform || "本地录入";
    return classifyLedgerCandidate(
      {
        id: p.id,
        platform,
        orderNo: p.orderNo || null,
        mergeKey: buildMergeKey({ platform, orderNo: p.orderNo }),
        trackingNo: p.trackingNo || null,
      },
      server,
    );
  });
  const summary = summarizeLedgerMigrate(rows);
  const ledgerDigest = await computeLedgerDigest(db);
  const digest = inputDigestFromKeys(rows.map((r) => r.id));
  const byId = new Map(packages.map((p) => [p.id, p]));

  const [batch] = await db
    .insert(importBatches)
    .values({
      sourceKind: "local_packages",
      inputDigest: digest,
      ledgerDigest,
      status: "previewed",
      summary,
    })
    .returning();

  for (const row of rows) {
    const local = byId.get(row.id);
    const plannedAction =
      row.bucket === "create"
        ? "create"
        : row.bucket === "matched"
          ? "matched"
          : "conflict";
    await db.insert(importBatchItems).values({
      batchId: batch!.id,
      sourceKey: row.id,
      plannedAction,
      status: "planned",
      reason: row.reason,
      targetOrderId: row.matchedOrderId,
      payload: local
        ? {
            local,
            flat: {
              购物平台: local.platform || "本地录入",
              订单号: local.orderNo || "",
              运单号: local.trackingNo || "",
              物流公司: local.carrier || "",
              备注: local.itemNote || "",
              订单状态: local.status || "待核实",
              币种: local.currency || "",
              金额: local.amount || "",
            },
          }
        : { id: row.id },
    });
  }

  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "import.preview",
    objectType: "import_batch",
    objectId: batch!.id,
    summary: `导入预演 local_packages：create=${summary.create} matched=${summary.matched} conflict=${summary.conflict}`,
    diff: { ledgerDigest, inputDigest: digest, summary },
  });

  const items = await listImportBatchItems(db, batch!.id);
  return {
    ok: true as const,
    batch,
    items,
    ledgerDigest,
    inputDigest: digest,
    summary,
  };
}

export async function getImportBatch(db: AppDb, batchId: string) {
  const [batch] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId));
  if (!batch) return null;
  const items = await listImportBatchItems(db, batchId);
  return { batch, items };
}

export async function listImportBatchItems(db: AppDb, batchId: string) {
  return db
    .select()
    .from(importBatchItems)
    .where(eq(importBatchItems.batchId, batchId))
    .orderBy(asc(importBatchItems.sourceKey));
}

export async function listImportBatches(db: AppDb, limit = 20) {
  return db
    .select()
    .from(importBatches)
    .orderBy(desc(importBatches.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
}

/** T13: surface cutover markers stored in summary JSON. */
export function extractImportBatchMarkers(summary: unknown): {
  reconciledAt: string | null;
  reconciledBy: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
} {
  const s =
    typeof summary === "object" && summary
      ? (summary as Record<string, unknown>)
      : {};
  return {
    reconciledAt:
      typeof s.reconciledAt === "string" && s.reconciledAt ? s.reconciledAt : null,
    reconciledBy:
      typeof s.reconciledBy === "string" && s.reconciledBy
        ? s.reconciledBy
        : null,
    releasedAt:
      typeof s.releasedAt === "string" && s.releasedAt ? s.releasedAt : null,
    releasedBy:
      typeof s.releasedBy === "string" && s.releasedBy ? s.releasedBy : null,
  };
}

export type ImportBatchProvenance = {
  id: string;
  sourceKind: string;
  status: string;
  createdAt: Date;
  committedAt: Date | null;
  updatedAt: Date;
  reconciledAt: string | null;
  reconciledBy: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
};

export async function listImportBatchesWithProvenance(
  db: AppDb,
  limit = 20,
): Promise<ImportBatchProvenance[]> {
  const rows = await listImportBatches(db, limit);
  return rows.map((b) => ({
    id: b.id,
    sourceKind: b.sourceKind,
    status: b.status,
    createdAt: b.createdAt,
    committedAt: b.committedAt,
    updatedAt: b.updatedAt,
    ...extractImportBatchMarkers(b.summary),
  }));
}

/** Most recently created batch that has been released (cutover recorded). */
export async function latestReleasedImportBatch(
  db: AppDb,
): Promise<ImportBatchProvenance | null> {
  const rows = await listImportBatchesWithProvenance(db, 50);
  return rows.find((r) => Boolean(r.releasedAt)) || null;
}

/** Clear stuck committing leases so crashed workers do not block forever. */
export async function recoverExpiredImportLeases(db: AppDb, now = new Date()) {
  const rows = await db
    .update(importBatches)
    .set({
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(importBatches.status, "committing"),
        or(
          lt(importBatches.leaseExpiresAt, now),
          sql`${importBatches.leaseExpiresAt} is null`,
        ),
      ),
    )
    .returning({ id: importBatches.id });

  for (const row of rows) {
    await db
      .update(importBatchItems)
      .set({ status: "planned", updatedAt: now })
      .where(
        and(
          eq(importBatchItems.batchId, row.id),
          eq(importBatchItems.status, "processing"),
        ),
      );
  }
  return rows;
}

export type ClaimImportLeaseResult =
  | { ok: true; batch: typeof importBatches.$inferSelect }
  | {
      ok: false;
      conflict: "lease_held";
      message: string;
      leaseOwner: string | null;
      leaseExpiresAt: Date | null;
    };

/**
 * Take the commit lease. A live lease (any owner) blocks; callers with the
 * same idempotency/owner treat that as in-progress replay after lost response.
 * Expired leases are stolen so crashed workers cannot stick forever.
 */
export async function claimImportCommitLease(
  db: AppDb,
  batchId: string,
  owner: string,
  ttlMs = IMPORT_COMMIT_LEASE_MS,
): Promise<ClaimImportLeaseResult> {
  const now = new Date();
  const expires = new Date(now.getTime() + ttlMs);
  const [existing] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId));
  if (!existing) {
    return {
      ok: false,
      conflict: "lease_held",
      message: "导入批次不存在",
      leaseOwner: null,
      leaseExpiresAt: null,
    };
  }

  const leaseLive =
    existing.status === "committing" &&
    Boolean(existing.leaseOwner) &&
    existing.leaseExpiresAt != null &&
    existing.leaseExpiresAt > now;

  if (leaseLive) {
    return {
      ok: false,
      conflict: "lease_held",
      message:
        existing.leaseOwner === owner
          ? "导入提交进行中（同幂等键），请查询批次进度"
          : "导入提交租约仍有效，请稍后重试或使用相同幂等键查询进度",
      leaseOwner: existing.leaseOwner,
      leaseExpiresAt: existing.leaseExpiresAt,
    };
  }

  const [row] = await db
    .update(importBatches)
    .set({
      status: "committing",
      leaseOwner: owner,
      leaseExpiresAt: expires,
      updatedAt: now,
    })
    .where(eq(importBatches.id, batchId))
    .returning();

  return { ok: true, batch: row! };
}

async function releaseImportCommitLease(
  db: AppDb,
  batchId: string,
  owner: string,
  patch: {
    status: string;
    summary?: unknown;
    committedAt?: Date | null;
    ledgerDigest?: string;
  },
) {
  const now = new Date();
  const [row] = await db
    .update(importBatches)
    .set({
      status: patch.status,
      summary: patch.summary as typeof importBatches.$inferInsert.summary,
      committedAt: patch.committedAt ?? null,
      ledgerDigest: patch.ledgerDigest,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(eq(importBatches.id, batchId), eq(importBatches.leaseOwner, owner)),
    )
    .returning();
  return row;
}

/** Atomically mark a planned item as processing (only planned — not processing). */
async function claimImportItem(db: AppDb, itemId: string) {
  const [claimed] = await db
    .update(importBatchItems)
    .set({ status: "processing", error: null, updatedAt: new Date() })
    .where(
      and(
        eq(importBatchItems.id, itemId),
        eq(importBatchItems.status, "planned"),
      ),
    )
    .returning();
  return claimed ?? null;
}

export type CommitImportOptions = {
  expectedLedgerDigest?: string;
  idempotencyKey?: string;
  actor?: string;
  /** Process at most N remaining planned items (partial commit / crash drill). */
  limit?: number;
  /** Skip ledger digest check (dangerous; tests/emergency only). */
  force?: boolean;
  /** Override lease owner (tests). Defaults to idempotencyKey or actor:uuid. */
  leaseOwner?: string;
  /** Lease TTL override (tests). */
  leaseTtlMs?: number;
};

export async function commitImportBatch(
  db: AppDb,
  batchId: string,
  options: CommitImportOptions = {},
) {
  const actor = options.actor || currentActor();
  const leaseOwner =
    options.leaseOwner ||
    options.idempotencyKey ||
    `${actor}:${randomUUID()}`;

  await recoverExpiredImportLeases(db);

  if (options.idempotencyKey) {
    const [byKey] = await db
      .select()
      .from(importBatches)
      .where(eq(importBatches.idempotencyKey, options.idempotencyKey));
    if (byKey && byKey.id !== batchId) {
      if (byKey.status === "committed") {
        const items = await listImportBatchItems(db, byKey.id);
        return {
          ok: true as const,
          idempotent: true as const,
          batch: byKey,
          items,
        };
      }
      return {
        ok: false as const,
        conflict: "idempotency_key_in_use" as const,
        message: "幂等键已绑定其他未完成批次",
        batchId: byKey.id,
      };
    }
  }

  const [batch] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId));
  if (!batch) {
    return { ok: false as const, message: "导入批次不存在" };
  }

  if (batch.status === "committed") {
    const items = await listImportBatchItems(db, batchId);
    return {
      ok: true as const,
      idempotent: true as const,
      batch,
      items,
    };
  }

  const currentDigest = await computeLedgerDigest(db);
  const expected = options.expectedLedgerDigest || batch.ledgerDigest;
  if (!options.force && currentDigest !== expected) {
    return {
      ok: false as const,
      conflict: "ledger_digest_mismatch" as const,
      message: `台账已变化，请重新预演（预演 ${expected}，当前 ${currentDigest}）`,
      currentDigest,
      expectedDigest: expected,
    };
  }

  if (options.idempotencyKey && !batch.idempotencyKey) {
    try {
      await db
        .update(importBatches)
        .set({
          idempotencyKey: options.idempotencyKey,
          updatedAt: new Date(),
        })
        .where(eq(importBatches.id, batchId));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/unique|duplicate|23505/i.test(message)) {
        return {
          ok: false as const,
          conflict: "idempotency_key_in_use" as const,
          message: "幂等键写入冲突",
        };
      }
      throw err;
    }
  }

  const claimed = await claimImportCommitLease(
    db,
    batchId,
    leaseOwner,
    options.leaseTtlMs ?? IMPORT_COMMIT_LEASE_MS,
  );
  if (!claimed.ok) {
    // Lost-response / double-click: same owner → soft in-progress snapshot.
    // Different owner → hard 409 lease_held.
    const items = await listImportBatchItems(db, batchId);
    const [fresh] = await db
      .select()
      .from(importBatches)
      .where(eq(importBatches.id, batchId));
    const remaining = items.filter(
      (i) => i.status === "planned" || i.status === "processing",
    ).length;
    if (claimed.leaseOwner === leaseOwner) {
      return {
        ok: true as const,
        idempotent: true as const,
        inProgress: true as const,
        batch: fresh!,
        items,
        remaining,
      };
    }
    return {
      ok: false as const,
      conflict: "lease_held" as const,
      message: claimed.message,
      leaseOwner: claimed.leaseOwner,
      leaseExpiresAt: claimed.leaseExpiresAt,
      remaining,
    };
  }

  let items = await listImportBatchItems(db, batchId);
  // Only planned rows are eligible; processing is reserved by the live lease holder.
  const pending = items.filter((i) => i.status === "planned");
  const slice =
    options.limit != null ? pending.slice(0, options.limit) : pending;

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of slice) {
    const locked = await claimImportItem(db, item.id);
    if (!locked) {
      // Another worker claimed it — treat as skip for this pass.
      skipped += 1;
      continue;
    }

    if (
      locked.plannedAction === "matched" ||
      locked.plannedAction === "conflict"
    ) {
      await db
        .update(importBatchItems)
        .set({
          status: "skipped",
          error: null,
          updatedAt: new Date(),
        })
        .where(eq(importBatchItems.id, locked.id));
      skipped += 1;
      continue;
    }

    if (locked.plannedAction !== "create") {
      await db
        .update(importBatchItems)
        .set({
          status: "skipped",
          reason: locked.reason || "not_create",
          updatedAt: new Date(),
        })
        .where(eq(importBatchItems.id, locked.id));
      skipped += 1;
      continue;
    }

    const payload = (locked.payload || {}) as {
      shipment?: SnapshotShipmentLike;
      local?: LocalPackageImportInput;
      flat?: Record<string, unknown>;
    };
    const shipment = payload.shipment;
    const local = payload.local;
    const flat = payload.flat || {};
    const platform = String(
      shipment?.platform ||
        local?.platform ||
        flat["购物平台"] ||
        "本地录入",
    ).trim();
    const orderNo = String(
      shipment?.orderId || local?.orderNo || flat["订单号"] || "",
    ).trim();

    if (!platform || !orderNo) {
      await db
        .update(importBatchItems)
        .set({
          status: "failed",
          error: "缺少平台或订单号，无法创建",
          updatedAt: new Date(),
        })
        .where(eq(importBatchItems.id, locked.id));
      failed += 1;
      continue;
    }

    try {
      const trackingNo =
        shipment?.trackingNo ||
        local?.trackingNo ||
        (flat["运单号"] != null ? String(flat["运单号"]) : undefined);
      const carrier =
        shipment?.carrier ||
        local?.carrier ||
        (flat["物流公司"] != null ? String(flat["物流公司"]) : undefined);
      const statusHint =
        shipment?.status ||
        local?.status ||
        (flat["订单状态"] as string) ||
        "待核实";
      const createdOrder = await createOrder(db, {
        platform,
        orderNo,
        notes:
          shipment?.note ||
          shipment?.name ||
          local?.itemNote ||
          (flat["备注"] as string) ||
          (flat["商品名称"] as string) ||
          undefined,
        status: statusHint,
        currency: shipment?.amount?.includes("$")
          ? "USD"
          : local?.currency || (flat["币种"] as string) || undefined,
        amount: local?.amount || (flat["金额"] as string) || undefined,
        orderedAt: local?.orderedAt || undefined,
        expectedDeliveryDate: local?.eta || undefined,
        items: shipment?.item
          ? [{ name: shipment.item, quantity: 1 }]
          : local?.itemNote
            ? [{ name: local.itemNote, quantity: 1 }]
            : flat["商品名称"]
              ? [{ name: String(flat["商品名称"]), quantity: 1 }]
              : undefined,
        package:
          trackingNo || carrier
            ? {
                carrier,
                trackingNo,
                stage: statusToStage(statusHint),
              }
            : undefined,
        actor,
      });

      if (createdOrder.conflict) {
        await db
          .update(importBatchItems)
          .set({
            status: "skipped",
            reason: createdOrder.conflict,
            targetOrderId: createdOrder.existing?.id,
            updatedAt: new Date(),
          })
          .where(eq(importBatchItems.id, locked.id));
        skipped += 1;
        continue;
      }

      await db
        .update(importBatchItems)
        .set({
          status: "committed",
          targetOrderId: createdOrder.order?.id,
          error: null,
          updatedAt: new Date(),
        })
        .where(eq(importBatchItems.id, locked.id));
      created += 1;
    } catch (err) {
      await db
        .update(importBatchItems)
        .set({
          status: "failed",
          error: (err instanceof Error ? err.message : String(err)).slice(
            0,
            1000,
          ),
          updatedAt: new Date(),
        })
        .where(eq(importBatchItems.id, locked.id));
      failed += 1;
    }
  }

  items = await listImportBatchItems(db, batchId);
  const remaining = items.filter(
    (i) => i.status === "planned" || i.status === "processing",
  ).length;
  const done = remaining === 0;
  const commitSummary = {
    ...(typeof batch.summary === "object" && batch.summary
      ? (batch.summary as Record<string, unknown>)
      : {}),
    commit: {
      created,
      skipped,
      failed,
      remaining,
      at: new Date().toISOString(),
    },
  };

  const fresh = await releaseImportCommitLease(db, batchId, leaseOwner, {
    status: done ? "committed" : "committing",
    summary: commitSummary,
    committedAt: done ? new Date() : null,
    ledgerDigest: done ? await computeLedgerDigest(db) : batch.ledgerDigest,
  });

  // If lease release missed (owner mismatch), still read current row.
  const [fallback] = fresh
    ? [fresh]
    : await db
        .select()
        .from(importBatches)
        .where(eq(importBatches.id, batchId));

  await db.insert(auditLogs).values({
    actor,
    action: done ? "import.commit" : "import.commit_partial",
    objectType: "import_batch",
    objectId: batchId,
    summary: done
      ? `导入提交完成：created=${created} skipped=${skipped} failed=${failed}`
      : `导入部分提交：created=${created} skipped=${skipped} failed=${failed} remaining=${remaining}`,
    diff: commitSummary.commit,
  });

  return {
    ok: true as const,
    batch: fallback!,
    items,
    created,
    skipped,
    failed,
    remaining,
    complete: done,
  };
}

export { summarizeLedgerMigrate };
