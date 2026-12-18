/**
 * Persistent sync-job helpers for Notion mirrors (plan §7 / T02–T04).
 * Intent lives in notion_mirrors: target version, lease, uncertain state.
 */
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { notionMirrors, orders } from "../db/schema.ts";

export const MIRROR_LEASE_MS = 60_000;

export type MirrorJobStatus =
  | "pending"
  | "running"
  | "retry_wait"
  | "synced"
  | "failed"
  | "skipped"
  | "uncertain"
  | "needs_attention";

/** Enqueue / bump Notion mirror intent to at least the order's rowVersion. */
export async function enqueueNotionMirrorJob(
  db: AppDb,
  orderId: string,
  opts?: { targetVersion?: number; reason?: string },
) {
  const [order] = await db
    .select({ id: orders.id, rowVersion: orders.rowVersion })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) {
    return { ok: false as const, message: "订单不存在" };
  }
  const targetVersion = Math.max(
    opts?.targetVersion ?? 0,
    order.rowVersion || 1,
  );

  const [existing] = await db
    .select()
    .from(notionMirrors)
    .where(eq(notionMirrors.orderId, orderId));

  if (!existing) {
    const [row] = await db
      .insert(notionMirrors)
      .values({
        orderId,
        status: "pending",
        targetVersion,
        attempts: 0,
        nextAttemptAt: new Date(),
      })
      .returning();
    return { ok: true as const, mirror: row!, created: true as const };
  }

  const nextTarget = Math.max(existing.targetVersion || 1, targetVersion);
  const alreadyCaughtUp =
    existing.status === "synced" &&
    (existing.syncedVersion || 0) >= nextTarget &&
    Boolean(existing.notionPageId);

  if (alreadyCaughtUp) {
    return { ok: true as const, mirror: existing, created: false as const };
  }

  // Merge pending intents: keep the highest target version (plan §7.3).
  const reopen =
    existing.status === "synced" ||
    existing.status === "skipped" ||
    existing.status === "failed" ||
    existing.status === "retry_wait" ||
    existing.status === "needs_attention"
      ? "pending"
      : existing.status === "uncertain"
        ? "uncertain"
        : existing.status === "running"
          ? "running"
          : "pending";

  const [row] = await db
    .update(notionMirrors)
    .set({
      targetVersion: nextTarget,
      status: reopen,
      nextAttemptAt: new Date(),
      updatedAt: new Date(),
      lastError:
        opts?.reason && reopen === "pending"
          ? null
          : existing.lastError,
    })
    .where(eq(notionMirrors.id, existing.id))
    .returning();

  return { ok: true as const, mirror: row!, created: false as const };
}

/** Reclaim running jobs whose lease expired so restarts cannot stick forever. */
export async function recoverExpiredMirrorLeases(db: AppDb, now = new Date()) {
  const rows = await db
    .update(notionMirrors)
    .set({
      status: "pending",
      leaseOwner: null,
      leaseExpiresAt: null,
      nextAttemptAt: now,
      updatedAt: now,
      lastError: "lease_expired_recovered",
    })
    .where(
      and(
        eq(notionMirrors.status, "running"),
        or(
          lt(notionMirrors.leaseExpiresAt, now),
          sql`${notionMirrors.leaseExpiresAt} is null`,
        ),
      ),
    )
    .returning({ id: notionMirrors.id, orderId: notionMirrors.orderId });
  return rows;
}

/**
 * Jobs due for executor/retry: pending/failed/uncertain/retry_wait with
 * next_attempt_at null or ≤ now. Skips lease-held running rows.
 */
export async function listDueMirrorJobs(
  db: AppDb,
  opts?: { now?: Date; limit?: number },
) {
  const now = opts?.now || new Date();
  const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
  return db
    .select({
      orderId: notionMirrors.orderId,
      status: notionMirrors.status,
      nextAttemptAt: notionMirrors.nextAttemptAt,
      attempts: notionMirrors.attempts,
      targetVersion: notionMirrors.targetVersion,
    })
    .from(notionMirrors)
    .where(
      and(
        inArray(notionMirrors.status, [
          "pending",
          "failed",
          "uncertain",
          "retry_wait",
        ]),
        or(
          isNull(notionMirrors.nextAttemptAt),
          lte(notionMirrors.nextAttemptAt, now),
        ),
      ),
    )
    .orderBy(asc(notionMirrors.nextAttemptAt), asc(notionMirrors.updatedAt))
    .limit(limit);
}

export async function claimMirrorLease(
  db: AppDb,
  orderId: string,
  owner: string,
  ttlMs = MIRROR_LEASE_MS,
) {
  const now = new Date();
  const expires = new Date(now.getTime() + ttlMs);
  const [existing] = await db
    .select()
    .from(notionMirrors)
    .where(eq(notionMirrors.orderId, orderId));
  if (!existing) return { ok: false as const, message: "镜像作业不存在" };

  if (
    existing.status === "running" &&
    existing.leaseExpiresAt &&
    existing.leaseExpiresAt > now &&
    existing.leaseOwner &&
    existing.leaseOwner !== owner
  ) {
    return {
      ok: false as const,
      message: "作业租约仍有效",
      conflict: "lease_held" as const,
    };
  }

  const [row] = await db
    .update(notionMirrors)
    .set({
      status: "running",
      leaseOwner: owner,
      leaseExpiresAt: expires,
      updatedAt: now,
    })
    .where(eq(notionMirrors.id, existing.id))
    .returning();

  return { ok: true as const, mirror: row! };
}

export async function releaseMirrorLease(
  db: AppDb,
  orderId: string,
  patch: {
    status: MirrorJobStatus;
    lastError?: string | null;
    notionPageId?: string | null;
    notionUrl?: string | null;
    mergeKey?: string | null;
    payloadHash?: string | null;
    attempts?: number;
    syncedVersion?: number | null;
    targetVersion?: number;
    lastSyncedAt?: Date | null;
    nextAttemptAt?: Date | null;
  },
) {
  const [existing] = await db
    .select()
    .from(notionMirrors)
    .where(eq(notionMirrors.orderId, orderId));
  if (!existing) return null;

  const [row] = await db
    .update(notionMirrors)
    .set({
      status: patch.status,
      lastError:
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
      notionPageId:
        patch.notionPageId !== undefined
          ? patch.notionPageId
          : existing.notionPageId,
      notionUrl:
        patch.notionUrl !== undefined ? patch.notionUrl : existing.notionUrl,
      mergeKey:
        patch.mergeKey !== undefined ? patch.mergeKey : existing.mergeKey,
      payloadHash:
        patch.payloadHash !== undefined
          ? patch.payloadHash
          : existing.payloadHash,
      attempts:
        patch.attempts !== undefined ? patch.attempts : existing.attempts,
      syncedVersion:
        patch.syncedVersion !== undefined
          ? patch.syncedVersion
          : existing.syncedVersion,
      targetVersion:
        patch.targetVersion !== undefined
          ? patch.targetVersion
          : existing.targetVersion,
      lastSyncedAt:
        patch.lastSyncedAt !== undefined
          ? patch.lastSyncedAt
          : existing.lastSyncedAt,
      nextAttemptAt:
        patch.nextAttemptAt !== undefined
          ? patch.nextAttemptAt
          : existing.nextAttemptAt,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(notionMirrors.id, existing.id))
    .returning();
  return row || null;
}
