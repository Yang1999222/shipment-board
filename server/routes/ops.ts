/** ops routes (moved verbatim from the old server/index.ts if-chain). */
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  listAuditLogs,
} from "../services/auditLogs.ts";
import {
  getMinimalHealth,
  getOpsHealth,
} from "../services/boardHealth.ts";
import {
  countPendingDeferred,
  flushDeferredInbounds,
  listDeferredInbounds,
} from "../services/deferredInbounds.ts";
import {
  getObservationStatus,
} from "../services/observationCleanup.ts";
import {
  freezeWrites,
  isWriteFrozen,
  readWriteFreeze,
  unfreezeWrites,
} from "../services/writeFreeze.ts";

import {
  backupSchedule,
  listBackups,
  replanBackup,
  runBackup,
} from "../services/autoBackup.ts";
import { getDbClient } from "../db/client.ts";

export const opsRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/ops/backups",
    role: "admin",
    handle: async ({ res }) => {
      send(res, 200, { ok: true, schedule: backupSchedule(), backups: listBackups() });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/ops/backup",
    role: "admin",
    handle: async ({ res }) => {
      const client = getDbClient();
      if (!client) {
        send(res, 503, { ok: false, message: "数据库未打开，无法备份" });
        return;
      }
      const result = await runBackup(client);
      if (result.ok) replanBackup();
      send(res, result.ok ? 200 : 500, result);
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/health",
    helper: true,
    handle: async ({ res, db }) => {
      // Anonymous probe: ok + authRequired only (T14 / §9.1). Freeze lives on ops.
      send(res, 200, await getMinimalHealth(db));
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/ops/health",
    handle: async ({ res, db }) => {
      const health = await getOpsHealth(db);
      send(res, 200, {
        ...health,
        writeFrozen: isWriteFrozen(),
        writeFreeze: readWriteFreeze(),
      });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/ops/observation",
    handle: async ({ res, db }) => {
      const observation = await getObservationStatus(db);
      send(res, 200, { ok: true, observation });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/ops/write-freeze",
    role: "admin",
    handle: async ({ req, res }) => {
      const rawBody = await readBody(req);
      const body =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : {};
      const reason =
        typeof body.reason === "string"
          // eslint-disable-next-line no-control-regex -- strip control chars from freeze reason
          ? body.reason.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200)
          : "";
      const state = freezeWrites({
        reason: reason || "ops_stop_write",
        frozenBy: currentActor(),
      });
      send(res, 200, { ok: true, freeze: state });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/ops/write-unfreeze",
    role: "admin",
    handle: async ({ res, db }) => {
      const cleared = unfreezeWrites();
      const flush = await flushDeferredInbounds(db, { actor: "ops" });
      send(res, 200, { ok: true, cleared, flush });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/ops/deferred",
    role: "admin",
    handle: async ({ res, url, db }) => {
      const pending = await countPendingDeferred(db);
      const rows = await listDeferredInbounds(db, {
        status: url.searchParams.get("status") || undefined,
        limit: Number(url.searchParams.get("limit") || 50) || 50,
      });
      send(res, 200, { ok: true, pending, rows });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/ops/deferred/flush",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const rawBody = await readBody(req);
      const body =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : {};
      const flush = await flushDeferredInbounds(db, {
        actor: "ops",
        limit: typeof body.limit === "number" ? body.limit : undefined,
      });
      send(res, flush.ok ? 200 : 207, { ok: flush.ok, flush });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/audit",
    handle: async ({ res, url, db }) => {
      const audits = await listAuditLogs(db, {
        limit: Number(url.searchParams.get("limit") || 30) || 30,
        action: url.searchParams.get("action") || undefined,
        objectType: url.searchParams.get("objectType") || undefined,
        objectId: url.searchParams.get("objectId") || undefined,
        actor: url.searchParams.get("actor") || undefined,
      });
      send(res, 200, { ok: true, audits });
      return;
    },
  },
];
