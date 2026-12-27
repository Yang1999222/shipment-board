/**
 * v3 合箱和费用。
 *
 *   GET    /api/consolidations                  → {boxes: BoxView[]}（待填单号的在前）
 *   POST   /api/consolidations                  {packageIds, trackingNo?, carrier?, note?, fee?: {amount, currency, paidDay?, note?}}
 *   PUT    /api/consolidations/:id              {trackingNo?, carrier?, note?} 填单号 / 改单号
 *   DELETE /api/consolidations/:id              拆开（包裹退回合箱前，费用一起删）
 *   POST   /api/consolidations/split            拆箱：一个包裹分成几个出库包裹（沿用旧做法）
 *   POST   /api/consolidations/:id/costs        {kind, amount, currency, paidDay?, note?}
 *   GET    /api/packages/:id/costs              → {costs}（自己的 + 所在箱子的）
 *   POST   /api/packages/:id/costs              同上
 *   DELETE /api/costs/:id
 *   POST   /api/costs/:id/restore      「撤销」：删掉的那笔原样放回
 */
import { currentActor } from "../identity.ts";
import { cachedRead } from "../http/readCache.ts";
import { readBody, send, sendPrepared } from "../http/respond.ts";
import type { Route, RouteContext } from "../http/router.ts";
import type { AppDb } from "../db/client.ts";
import { createBox, createSplit, listBoxes, undoBox, updateBox } from "../services/consolidations.ts";
import { addCost, packageCosts, removeCost, restoreCost } from "../services/costs.ts";
import { refreshPackageTrackAfterLink } from "../services/trackRefresh.ts";
import { isUuid } from "../services/trash.ts";

/** 填了新单号马上查一次；同单号只查一次，结果写给箱里每个包裹。不等它。 */
function trackBox(db: AppDb, packageIds: string[]) {
  if (packageIds[0]) void refreshPackageTrackAfterLink(db, packageIds[0], { actor: currentActor() });
}

const text = (v: unknown) => (typeof v === "string" ? v : undefined);

async function postCost({ req, res, db, match }: RouteContext, scope: "package" | "consolidation") {
  if (!isUuid(match[1])) return send(res, 404, { ok: false, message: "找不到要记费用的包裹或箱子" });
  const body = ((await readBody(req)) || {}) as Record<string, unknown>;
  const r = await addCost(db, scope, match[1], body);
  send(res, r.ok ? 200 : r.status, r);
}

export const consolidationRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/consolidations",
    handle: async ({ res, db }) =>
      sendPrepared(res, 200, await cachedRead(db, "consolidations", async () => ({ ok: true, boxes: await listBoxes(db) }))),
  },
  {
    method: "POST",
    pattern: "/api/consolidations",
    handle: async ({ req, res, db }) => {
      const r = await createBox(db, ((await readBody(req)) || {}) as Record<string, unknown>);
      if (r.ok && r.status === "shipped") trackBox(db, r.packageIds);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/consolidations/split",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      const parts = (Array.isArray(body.parts) ? body.parts : []).map((p) => {
        const row = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
        return { carrier: text(row.carrier), trackingNo: text(row.trackingNo), stage: text(row.stage) };
      });
      const r = await createSplit(db, {
        parentPackageId: String(body.parentPackageId || ""),
        parts,
        forwarder: text(body.forwarder),
        consolidationNo: text(body.consolidationNo),
        warehouse: text(body.warehouse),
        actor: currentActor(),
      });
      send(res, r.ok ? 200 : 400, r);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/consolidations\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      if (!isUuid(match[1])) return send(res, 404, { ok: false, message: "这一箱不存在了" });
      const r = await updateBox(db, match[1], ((await readBody(req)) || {}) as Record<string, unknown>);
      if (r.ok) trackBox(db, r.packageIds);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/consolidations\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      if (!isUuid(match[1])) return send(res, 404, { ok: false, message: "这一箱不存在了" });
      const r = await undoBox(db, match[1]);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/packages\/([^/]+)\/costs$/,
    handle: async ({ res, db, match }) => {
      if (!isUuid(match[1])) return send(res, 404, { ok: false, message: "包裹不存在" });
      send(res, 200, { ok: true, costs: await packageCosts(db, match[1]) });
    },
  },
  { method: "POST", pattern: /^\/api\/packages\/([^/]+)\/costs$/, handle: (ctx) => postCost(ctx, "package") },
  { method: "POST", pattern: /^\/api\/consolidations\/([^/]+)\/costs$/, handle: (ctx) => postCost(ctx, "consolidation") },
  {
    method: "DELETE",
    pattern: /^\/api\/costs\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      if (!isUuid(match[1])) return send(res, 404, { ok: false, message: "这笔费用已经删掉了" });
      const r = await removeCost(db, match[1]);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/costs\/([^/]+)\/restore$/,
    handle: async ({ res, db, match }) => {
      if (!isUuid(match[1])) return send(res, 404, { ok: false, message: "没找到删掉的这笔费用，请重新记一笔" });
      const r = await restoreCost(db, match[1]);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
];
