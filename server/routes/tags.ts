/**
 * v2.37.0 标签与分类（Stitch「设置 · 标签与分类」）。
 *
 * GET    /api/tags                  → { ok, tags: [{ id, name, color, sortOrder, count }] }
 * POST   /api/tags                  { name, color? } → 201 { ok, tag }；重名 409
 * POST   /api/tags/reorder          { ids } → { ok, tags }（按给的顺序排）
 * PUT    /api/tags/:id              { name?, color? } → { ok, tag }
 * DELETE /api/tags/:id              → { ok, removedFrom }（从所有订单上去掉）
 * POST   /api/tags/:id/orders       { orderIds, on } → { ok, changed, skipped }（批量打 / 去）
 * PUT    /api/orders/:id/tags       { tagIds } → { ok, tagIds }（一单的标签整个换掉）
 * POST   /api/tags/presets          → { ok, added, linked, tagged }（v2.44.0 加常用转运标签）
 * POST   /api/tags/auto-apply       → { ok, tagged, orders }（v2.44.0 按关键词识别全部订单）
 */
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  addShippingPresets,
  applyTag,
  autoTagOrders,
  createTag,
  deleteTag,
  listTags,
  reorderTags,
  setOrderTags,
  updateTag,
  type TagFail,
} from "../services/tags.ts";

const sendFail = (res: Parameters<typeof send>[0], r: TagFail) => send(res, r.status, r);

export const tagRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/tags",
    handle: async ({ res, db }) => {
      send(res, 200, { ok: true, tags: await listTags(db) });
    },
  },
  {
    method: "POST",
    pattern: "/api/tags",
    handle: async ({ req, res, db }) => {
      const r = await createTag(db, (await readBody(req)) as Record<string, unknown>);
      if (!r.ok) return sendFail(res, r);
      send(res, 201, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/tags/presets",
    handle: async ({ res, db }) => {
      const r = await addShippingPresets(db);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/tags/auto-apply",
    handle: async ({ res, db }) => {
      send(res, 200, { ok: true, ...(await autoTagOrders(db, "all")) });
    },
  },
  {
    method: "POST",
    pattern: "/api/tags/reorder",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await reorderTags(db, body.ids);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/tags\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const r = await updateTag(db, match[1]!, (await readBody(req)) as Record<string, unknown>);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/tags\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const r = await deleteTag(db, match[1]!);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/tags\/([^/]+)\/orders$/,
    handle: async ({ req, res, db, match }) => {
      const r = await applyTag(db, match[1]!, (await readBody(req)) as Record<string, unknown>);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/orders\/([^/]+)\/tags$/,
    handle: async ({ req, res, db, match }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await setOrderTags(db, match[1]!, body.tagIds);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
];
