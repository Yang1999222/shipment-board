/**
 * Shared sync_runs helpers for mail / track / Notion jobs.
 */
import { and, desc, eq } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { syncRuns } from "../db/schema.ts";

export type SyncRunKind =
  | "mail_sync"
  | "track_poll"
  | "notion_mirror"
  | "daily_sync";
export type SyncRunMode = string;
export type SyncRunStatus = "running" | "ok" | "partial" | "failed";

export async function startSyncRun(
  db: AppDb,
  input: { kind: SyncRunKind; mode: SyncRunMode },
) {
  const [run] = await db
    .insert(syncRuns)
    .values({
      kind: input.kind,
      mode: input.mode,
      status: "running",
    })
    .returning();
  return run!;
}

export async function finishSyncRun(
  db: AppDb,
  runId: string,
  input: {
    status: SyncRunStatus;
    total?: number;
    synced?: number;
    failed?: number;
    skipped?: number;
    error?: string | null;
  },
) {
  const [row] = await db
    .update(syncRuns)
    .set({
      status: input.status,
      total: input.total ?? 0,
      synced: input.synced ?? 0,
      failed: input.failed ?? 0,
      skipped: input.skipped ?? 0,
      error: input.error ? String(input.error).slice(0, 1000) : null,
      finishedAt: new Date(),
    })
    .where(eq(syncRuns.id, runId))
    .returning();
  return row!;
}

export function deriveRunStatus(input: {
  synced: number;
  failed: number;
  skipped?: number;
}): SyncRunStatus {
  if (input.failed <= 0) return "ok";
  if (input.synced > 0 || (input.skipped ?? 0) > 0) return "partial";
  return "failed";
}

export async function listSyncRunsByKind(
  db: AppDb,
  opts?: { kind?: SyncRunKind | string; limit?: number },
) {
  const limit = Math.min(Math.max(opts?.limit ?? 20, 1), 100);
  if (opts?.kind) {
    return db
      .select()
      .from(syncRuns)
      .where(eq(syncRuns.kind, opts.kind))
      .orderBy(desc(syncRuns.startedAt))
      .limit(limit);
  }
  return db
    .select()
    .from(syncRuns)
    .orderBy(desc(syncRuns.startedAt))
    .limit(limit);
}

export async function latestSyncRun(
  db: AppDb,
  kind: SyncRunKind,
) {
  const [row] = await db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, kind)))
    .orderBy(desc(syncRuns.startedAt))
    .limit(1);
  return row || null;
}

/** Serialize overlapping jobs of the same kind (mail sync / track poll). */
const locks = new Map<string, Promise<unknown>>();

export async function withSyncLock<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = locks.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate, () => gate);
  locks.set(key, chained);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === chained) locks.delete(key);
  }
}
