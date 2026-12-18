import type { AppDb } from "../db/client.ts";
import { publicProviderStatus } from "../../scripts/providers/index.mjs";
import { configuredBoardToken } from "../auth.ts";
import { healthCheck } from "./orders.ts";
import { countAuditLogs } from "./auditLogs.ts";
import { latestSyncRun } from "./syncRuns.ts";
import { effectiveTrackPollMinutes } from "./appSettings.ts";
import { BOOT_ID } from "../lifecycle.ts";

function syncBrief(run: Awaited<ReturnType<typeof latestSyncRun>>) {
  if (!run) return null;
  return {
    status: run.status,
    finishedAt: run.finishedAt
      ? new Date(run.finishedAt).toISOString()
      : null,
    error: run.error ? String(run.error).slice(0, 160) : null,
    synced: run.synced,
    failed: run.failed,
  };
}

/**
 * Anonymous /api/health — minimal liveness only (ARCHITECTURE_PLAN §9.1).
 * Do not expose dataDir, sync errors, provider config, or audit counts here.
 */
export async function getMinimalHealth(db: AppDb) {
  await healthCheck(db);
  return {
    ok: true as const,
    authRequired: Boolean(configuredBoardToken()),
    // Random per start, so the page can tell a restart finished. Not secret.
    boot: BOOT_ID,
  };
}

/** Authenticated ops probe — sync / provider presence / audit count. */
export async function getOpsHealth(db: AppDb) {
  await healthCheck(db);
  const provider = publicProviderStatus();
  const [mail, track, notion, auditCount] = await Promise.all([
    latestSyncRun(db, "mail_sync"),
    latestSyncRun(db, "track_poll"),
    latestSyncRun(db, "notion_mirror"),
    countAuditLogs(db),
  ]);

  return {
    ok: true as const,
    db: "ok",
    // 设置页 first, then TRACK_POLL_MINUTES.
    trackPollMinutes: effectiveTrackPollMinutes().minutes || null,
    trackPollerEnabled: effectiveTrackPollMinutes().minutes > 0,
    authRequired: Boolean(configuredBoardToken()),
    webhookEnabled: Boolean(String(process.env.TRACK_WEBHOOK_TOKEN || "").trim()),
    provider: {
      activeProvider: provider.activeProvider,
      activeProviderName: provider.activeProviderName,
      reason: provider.reason,
      hasCredentials: provider.hasCredentials,
      warning: provider.warning,
      configuredEnv: provider.configuredEnv,
    },
    sync: {
      mail_sync: syncBrief(mail),
      track_poll: syncBrief(track),
      notion_mirror: syncBrief(notion),
    },
    auditCount,
  };
}

/** @deprecated use getMinimalHealth / getOpsHealth */
export async function getBoardHealth(db: AppDb) {
  return getOpsHealth(db);
}
