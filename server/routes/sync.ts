/** sync routes (moved verbatim from the old server/index.ts if-chain). */
import { currentActor, currentIdentity } from "../identity.ts";
import { autoBackupProblem } from "../services/autoBackup.ts";
import { offsiteProblem } from "../services/offsiteBackup.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  checkRateLimit,
} from "../rateLimit.ts";
import {
  notionConfigured,
} from "../services/notionClient.ts";
import {
  applyNotionImportRows,
  countNotionImportByStatus,
  listNotionImportRows,
  listNotionMirrors,
  notionMirrorAttention,
  listSyncRuns,
  runNotionMirrorSync,
  stageFromSnapshotOrders,
  stageNotionImportPages,
} from "../services/notionSync.ts";
import {
  loadSnapshotShipments,
} from "../services/snapshotStore.ts";
import {
  latestSyncRun,
  listSyncRunsByKind,
} from "../services/syncRuns.ts";
import {
  dailySyncSchedule,
  runDailySync,
} from "../services/dailySync.ts";
import { mailPublicStatus } from "../services/mailIngest/config.ts";
import type { AppDb } from "../db/client.ts";
import { and, desc, eq, inArray } from "drizzle-orm";
import { syncRuns } from "../db/schema.ts";

/** Daily-sync view shared by /api/sync/status and /api/sync/notion. */
async function dailyView(db: AppDb) {
  const last = (statuses: string[]) =>
    db
      .select()
      .from(syncRuns)
      .where(and(eq(syncRuns.kind, "daily_sync"), inArray(syncRuns.status, statuses)))
      .orderBy(desc(syncRuns.startedAt))
      .limit(1)
      .then((rows) => rows[0]?.finishedAt || rows[0]?.startedAt || null);
  const [latest, lastOkAt, lastRunAt] = await Promise.all([
    latestSyncRun(db, "daily_sync"),
    last(["ok"]),
    last(["ok", "partial"]),
  ]);
  return {
    daily: {
      latest,
      lastOkAt,
      /** v3.4.1 最近一次同步，个别包裹没查到也算 */
      lastRunAt,
      schedule: dailySyncSchedule(),
    },
    mailConfigured: mailPublicStatus().configured,
  };
}

export const syncRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/sync/status",
    handle: async ({ res, db }) => {
      const [mail, track, notion, daily] = await Promise.all([
        latestSyncRun(db, "mail_sync"),
        latestSyncRun(db, "track_poll"),
        latestSyncRun(db, "notion_mirror"),
        dailyView(db),
      ]);
      send(res, 200, {
        ok: true,
        latest: { mail_sync: mail, track_poll: track, notion_mirror: notion },
        ...daily,
        // 异地备份停了要在主界面说；成员处理不了，不给
        backupProblem: currentIdentity().role === "admin" ? (autoBackupProblem() ?? offsiteProblem()) : null,
      });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/sync/daily",
    handle: async ({ res, db }) => {
      const limited = checkRateLimit("daily_sync");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const { mail, ...rest } = await runDailySync(db, { mode: "manual", actor: currentActor() });
      const result = { ...rest, ...(mail && currentIdentity().role === "admin" ? { mail } : {}) };
      // 200 even when a step failed: the run itself completed and the body
      // says which step failed (as /api/track/poll does with 207).
      send(res, 200, result);
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/sync/runs",
    handle: async ({ res, url, db }) => {
      const kind = url.searchParams.get("kind") || undefined;
      const limit = Number(url.searchParams.get("limit") || 20) || 20;
      const runs = await listSyncRunsByKind(db, { kind, limit });
      send(res, 200, { ok: true, runs });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/sync/notion",
    handle: async ({ res, db, url }) => {
      const all = url.searchParams.get("all") === "1";
      const [{ byStatus, total, attention }, runs, fullList] = await Promise.all([
        notionMirrorAttention(db),
        listSyncRuns(db, 10),
        all ? listNotionMirrors(db) : Promise.resolve(null),
      ]);
      const notionRuns = runs.filter((r) => r.kind === "notion_mirror");
      const count = (...st: string[]) => st.reduce((n, k) => n + (byStatus.get(k) || 0), 0);
      const failedMirrors = attention.filter((m) =>
        ["failed", "retry_wait"].includes(m.status),
      );
      const uncertainMirrors = attention.filter(
        (m) => m.status === "uncertain",
      );
      const [mailRun, trackRun, daily] = await Promise.all([
        latestSyncRun(db, "mail_sync"),
        latestSyncRun(db, "track_poll"),
        dailyView(db),
      ]);
      send(res, 200, {
        ok: true,
        ...daily,
        configured: notionConfigured(),
        // The board only reads mirrors that need attention. Returning every
        // order's mirror made this status call ~940 KB at 2000 orders, and the
        // sync bars poll it several times per page load. `?all=1` keeps the
        // full list available for debugging.
        mirrors: fullList ?? attention,
        mirrorsTotal: total,
        runs: notionRuns,
        latest: {
          mail_sync: mailRun,
          track_poll: trackRun,
          notion_mirror: notionRuns[0] || null,
        },
        summary: {
          failedMirrors: failedMirrors.length,
          uncertainMirrors: uncertainMirrors.length,
          pendingMirrors: count("pending", "retry_wait", "running"),
          lastRun: notionRuns[0] || null,
          lastError:
            failedMirrors.find((m) => m.lastError)?.lastError ||
            uncertainMirrors.find((m) => m.lastError)?.lastError ||
            notionRuns[0]?.error ||
            null,
        },
      });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/sync/notion",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("notion_sync");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const modeRaw = String(body.mode || "all");
      const mode =
        modeRaw === "retry" ||
        modeRaw === "due" ||
        modeRaw === "order" ||
        modeRaw === "all"
          ? (modeRaw as "all" | "retry" | "due" | "order")
          : "all";
      const result = await runNotionMirrorSync(db, {
        mode,
        orderId: body.orderId ? String(body.orderId) : undefined,
        actor: currentActor(),
        requireClient: false,
        limit: typeof body.limit === "number" ? body.limit : undefined,
      });
      send(res, result.ok ? 200 : 503, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/sync/notion/import",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const action = String(body.action || "stage_pages");

      if (action === "stage_snapshot") {
        const ordersList = await loadSnapshotShipments();
        const result = await stageFromSnapshotOrders(db, ordersList);
        send(res, 200, { ok: true, action, ...result });
        return;
      }

      if (action === "apply") {
        const ids = Array.isArray(body.ids)
          ? (body.ids as unknown[]).map(String)
          : undefined;
        const limit =
          typeof body.limit === "number" ? body.limit : undefined;
        const result = await applyNotionImportRows(db, {
          ids,
          limit,
          actor: currentActor(),
        });
        send(res, 200, { action, ...result });
        return;
      }

      const pages = Array.isArray(body.pages)
        ? (body.pages as {
            id: string;
            properties: Record<string, unknown>;
          }[])
        : [];
      if (!pages.length) {
        send(res, 400, {
          ok: false,
          message:
            "action=stage_pages 时 pages[] 必填；也可用 stage_snapshot / apply",
        });
        return;
      }
      const result = await stageNotionImportPages(db, pages);
      send(res, 200, { ok: true, action: "stage_pages", ...result });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/sync/notion/import",
    handle: async ({ res, db }) => {
      const rows = await listNotionImportRows(db);
      const counts = await countNotionImportByStatus(db);
      send(res, 200, { ok: true, rows, counts });
      return;
    },
  },
];
