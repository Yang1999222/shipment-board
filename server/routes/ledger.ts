/** ledger routes (moved verbatim from the old server/index.ts if-chain). */
import { currentActor, requireAdmin } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send, sendJsonText } from "../http/respond.ts";
import { stringifyInSlices } from "../http/jsonSlices.ts";
import {
  checkRateLimit,
} from "../rateLimit.ts";
import {
  commitImportBatch,
  getImportBatch,
  latestReleasedImportBatch,
  listImportBatchesWithProvenance,
  previewLocalPackagesImport,
  previewSnapshotImport,
} from "../services/importBatches.ts";
import type {
  LocalPackageImportInput,
} from "../services/importBatches.ts";
import {
  approveImportReconcile,
  buildImportReconcileReport,
  releaseImportCutover,
} from "../services/importReconcile.ts";
import {
  exportLedgerBackup,
  exportLedgerDeltaSince,
} from "../services/ledgerBackup.ts";
import {
  classifySnapshotAgainstLedger,
} from "../services/snapshotStore.ts";

const MAX_LOCAL_PACKAGES_IMPORT = 5000;

function objectBody(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export const ledgerRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/ledger/export",
    role: "admin",
    handle: async ({ res, db }) => {
      const limited = checkRateLimit("ledger_export");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const backup = await exportLedgerBackup(db);
      // v2.17.4：23 MB 的 JSON 分段拼、gzip 放线程池，导出时看板不再整段不响应。
      sendJsonText(res, 200, await stringifyInSlices({ ok: true, backup }));
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/ledger/delta",
    handle: async ({ res, url, db }) => {
      const since = url.searchParams.get("since");
      if (!since) {
        send(res, 400, {
          ok: false,
          message: "需要 since=ISO 时间（通常为 cutover releasedAt）",
        });
        return;
      }
      const delta = await exportLedgerDeltaSince(db, since);
      send(res, delta.ok ? 200 : 400, delta);
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/ledger/trial",
    handle: async ({ res, db }) => {
      const result = await classifySnapshotAgainstLedger(db);
      // v2.60.1：还没有 Notion 快照是常态，不算错误（以前回 404，工具页每次打开控制台都报红）；看 ok 和 message。
      send(res, 200, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/import/preview",
    handle: async ({ req, res, db }) => {
      const body = objectBody(await readBody(req));
      const source = String(body.source || "notion_snapshot");
      if (source === "notion_snapshot") {
        const result = await previewSnapshotImport(db, { actor: currentActor() });
        send(res, result.ok ? 200 : 404, result);
        return;
      }
      if (source === "local_packages") {
        const packages = Array.isArray(body.packages)
          ? (body.packages as LocalPackageImportInput[])
          : [];
        if (packages.length > MAX_LOCAL_PACKAGES_IMPORT) {
          send(res, 400, {
            ok: false,
            code: "too_many_packages",
            message: `单次最多导入 ${MAX_LOCAL_PACKAGES_IMPORT} 个包裹`,
          });
          return;
        }
        const result = await previewLocalPackagesImport(db, packages, {
          actor: currentActor(),
        });
        send(res, result.ok ? 200 : 400, result);
        return;
      }
      send(res, 400, {
        ok: false,
        message: "source 须为 notion_snapshot 或 local_packages",
      });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/import/batches",
    handle: async ({ res, url, db }) => {
      const limit = Number(url.searchParams.get("limit") || 20) || 20;
      const batches = await listImportBatchesWithProvenance(db, limit);
      const latestReleased = await latestReleasedImportBatch(db);
      send(res, 200, {
        ok: true,
        batches,
        latestReleased,
      });
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/import\/batches\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const importBatchMatch = match;
      const found = await getImportBatch(db, importBatchMatch[1]!);
      if (!found) {
        send(res, 404, { ok: false, message: "导入批次不存在" });
        return;
      }
      send(res, 200, { ok: true, ...found });
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/import\/batches\/([^/]+)\/commit$/,
    handle: async ({ req, res, db, match }) => {
      const importCommitMatch = match;
      const body = objectBody(await readBody(req));
      if (Boolean(body.force) && !requireAdmin(res)) return;
      const result = await commitImportBatch(db, importCommitMatch[1]!, {
        expectedLedgerDigest:
          typeof body.expectedLedgerDigest === "string"
            ? body.expectedLedgerDigest
            : undefined,
        idempotencyKey:
          typeof body.idempotencyKey === "string"
            ? body.idempotencyKey
            : undefined,
        limit: typeof body.limit === "number" ? body.limit : undefined,
        force: Boolean(body.force),
        actor: currentActor(),
      });
      const code = result.ok
        ? 200
        : "conflict" in result && result.conflict
          ? 409
          : 400;
      send(res, code, result);
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/import\/batches\/([^/]+)\/reconcile$/,
    handle: async ({ res, db, match }) => {
      const importReconcileMatch = match;
      const result = await buildImportReconcileReport(
        db,
        importReconcileMatch[1]!,
      );
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/import\/batches\/([^/]+)\/reconcile$/,
    handle: async ({ req, res, db, match }) => {
      const importReconcileMatch = match;
      const body = objectBody(await readBody(req));
      if (Boolean(body.force) && !requireAdmin(res)) return;
      const result = await approveImportReconcile(
        db,
        importReconcileMatch[1]!,
        {
          actor: currentActor(),
          force: Boolean(body.force),
        },
      );
      const code = result.ok
        ? 200
        : "conflict" in result && result.conflict
          ? 409
          : 400;
      send(res, code, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/import\/batches\/([^/]+)\/release$/,
    handle: async ({ req, res, db, match }) => {
      const importReleaseMatch = match;
      const body = objectBody(await readBody(req));
      if (Boolean(body.force) && !requireAdmin(res)) return;
      const result = await releaseImportCutover(db, importReleaseMatch[1]!, {
        actor: currentActor(),
        unfreeze: body.unfreeze !== false,
        force: Boolean(body.force),
      });
      const code = result.ok
        ? 200
        : "conflict" in result && result.conflict
          ? 409
          : 400;
      send(res, code, result);
      return;
    },
  },
];
