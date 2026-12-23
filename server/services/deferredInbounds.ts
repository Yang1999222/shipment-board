/**
 * T18: accept mail/webhook during write-freeze without applying; flush on unfreeze.
 */
import { asc, eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, deferredInbounds } from "../db/schema.ts";
import { syncMailInbox } from "./mailIngest.ts";
import { ingestTrackWebhook } from "./trackRefresh.ts";
import type { NormalizedTrackWebhook } from "./trackWebhookNormalize.ts";

export type DeferredKind = "track_webhook" | "mail_sync";

export async function enqueueDeferredInbound(
  db: AppDb,
  kind: DeferredKind,
  payload: unknown,
) {
  const [row] = await db
    .insert(deferredInbounds)
    .values({
      kind,
      payload: payload as Record<string, unknown>,
      status: "pending",
    })
    .returning();

  await db.insert(auditLogs).values({
    actor: "system",
    action: "deferred.enqueue",
    objectType: "deferred_inbound",
    objectId: row!.id,
    summary: `停写期入队 ${kind}`,
    diff: { kind },
  });

  return row!;
}

export async function countPendingDeferred(db: AppDb) {
  const rows = await db
    .select({
      kind: deferredInbounds.kind,
      n: sql<number>`count(*)::int`,
    })
    .from(deferredInbounds)
    .where(eq(deferredInbounds.status, "pending"))
    .groupBy(deferredInbounds.kind);
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byKind[r.kind] = Number(r.n);
    total += Number(r.n);
  }
  return { total, byKind };
}

export async function flushDeferredInbounds(
  db: AppDb,
  opts?: { limit?: number; actor?: string },
) {
  const limit = opts?.limit ?? 100;
  const actor = opts?.actor || "system";
  const pending = await db
    .select()
    .from(deferredInbounds)
    .where(eq(deferredInbounds.status, "pending"))
    .orderBy(asc(deferredInbounds.receivedAt))
    .limit(limit);

  let processed = 0;
  let failed = 0;
  const results: Array<{
    id: string;
    kind: string;
    ok: boolean;
    error?: string;
  }> = [];

  for (const row of pending) {
    try {
      if (row.kind === "track_webhook") {
        const payload = row.payload as NormalizedTrackWebhook;
        await ingestTrackWebhook(db, payload);
      } else if (row.kind === "mail_sync") {
        const body = (row.payload || {}) as {
          limit?: number;
          process?: boolean;
          mode?: string;
          range?: "since_last" | "7d" | "30d" | "window";
          window?: { from: string; to: string };
          unreadOnly?: boolean;
          mailboxId?: string;
        };
        await syncMailInbox(db, {
          limit: body.limit,
          process: body.process,
          mode: body.mode || "deferred_flush",
          range: body.range,
          window: body.window,
          unreadOnly: body.unreadOnly,
          mailboxId: body.mailboxId,
        });
      } else {
        throw new Error(`unknown deferred kind: ${row.kind}`);
      }

      await db
        .update(deferredInbounds)
        .set({
          status: "processed",
          processedAt: new Date(),
          error: null,
        })
        .where(eq(deferredInbounds.id, row.id));
      processed += 1;
      results.push({ id: row.id, kind: row.kind, ok: true });
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(
        0,
        1000,
      );
      await db
        .update(deferredInbounds)
        .set({
          status: "failed",
          processedAt: new Date(),
          error: message,
        })
        .where(eq(deferredInbounds.id, row.id));
      failed += 1;
      results.push({ id: row.id, kind: row.kind, ok: false, error: message });
    }
  }

  const remaining = await countPendingDeferred(db);

  await db.insert(auditLogs).values({
    actor,
    action: "deferred.flush",
    objectType: "deferred_inbound",
    summary: `停写补偿冲刷：processed=${processed} failed=${failed} remaining=${remaining.total}`,
    diff: { processed, failed, remaining },
  });

  return {
    ok: failed === 0,
    processed,
    failed,
    remaining: remaining.total,
    byKind: remaining.byKind,
    results,
  };
}

/** Retry failed rows by resetting to pending (manual ops). */
export async function requeueFailedDeferred(db: AppDb) {
  const rows = await db
    .update(deferredInbounds)
    .set({
      status: "pending",
      error: null,
      processedAt: null,
    })
    .where(eq(deferredInbounds.status, "failed"))
    .returning({ id: deferredInbounds.id });
  return rows;
}

export async function listDeferredInbounds(
  db: AppDb,
  opts?: { status?: string; limit?: number },
) {
  const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
  if (opts?.status) {
    return db
      .select()
      .from(deferredInbounds)
      .where(eq(deferredInbounds.status, opts.status))
      .orderBy(asc(deferredInbounds.receivedAt))
      .limit(limit);
  }
  return db
    .select()
    .from(deferredInbounds)
    .orderBy(asc(deferredInbounds.receivedAt))
    .limit(limit);
}
