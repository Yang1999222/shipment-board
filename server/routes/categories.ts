/**
 * v2.47.0 货物分类两级树。
 *
 * GET    /api/categories                 → { ok, categories: [{ id, parentId, name, color, sortOrder, keywords, auto, count }], uncategorized, leftOut, total }
 * POST   /api/categories                 { name, parentId?, color?, keywords?, auto? } → 201 { ok, category, classified }
 * PUT    /api/categories/:id             { name?, color?, keywords?, auto?, unsoldDays? } → { ok, category, classified }
 * DELETE /api/categories/:id             { moveTo?: 二级 id | null } → { ok, moved }；还有单没给 moveTo → 409 has_orders
 * POST   /api/categories/:id/merge       { into } → { ok, moved }
 * POST   /api/categories/reorder         { parentId, ids } → { ok }
 * POST   /api/categories/apply           { orderIds, categoryId | null } → { ok, changed }（手动归类，可批量）
 * POST   /api/categories/auto-apply      → { ok, classified }（按关键词归类还没归过的单）
 * GET    /api/categories/presets?keywords=1  → { ok, tops, added, skipped, keywords, classified, left }（只看会加什么，不写）
 * POST   /api/categories/presets         { keywords?: true } → { ok, added, skipped, keywords, classified }（keywords = 同名分类也补上缺的关键词）
 * PUT    /api/orders/:id/category        { categoryId | null } → { ok, changed }
 */
import type { Route } from "../http/router.ts";
import { cachedRead } from "../http/readCache.ts";
import { readBody, send, sendPrepared } from "../http/respond.ts";
import {
  addCategoryPresets,
  applyCategory,
  autoClassifyOrders,
  createCategory,
  deleteCategory,
  listCategories,
  mergeCategory,
  previewCategoryPresets,
  reorderCategories,
  updateCategory,
  type CategoryFail,
} from "../services/categories.ts";

const sendFail = (res: Parameters<typeof send>[0], r: CategoryFail) => send(res, r.status, r);
const body = async (req: Parameters<typeof readBody>[0]) => ((await readBody(req).catch(() => ({}))) || {}) as Record<string, unknown>;

export const categoryRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/categories",
    handle: async ({ res, db }) => {
      // 清单每次打开都要；数「还剩几单没分类」得把没分类的单都过一遍，没改过数据就用上次的
      await sendPrepared(res, 200, await cachedRead(db, "categories", () => listCategories(db)));
    },
  },
  {
    method: "POST",
    pattern: "/api/categories",
    handle: async ({ req, res, db }) => {
      const r = await createCategory(db, await body(req));
      if (!r.ok) return sendFail(res, r);
      send(res, 201, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/categories/presets",
    handle: async ({ req, res, db }) => {
      send(res, 200, await addCategoryPresets(db, (await body(req)).keywords === true));
    },
  },
  {
    method: "GET",
    pattern: "/api/categories/presets",
    handle: async ({ res, db, url }) => {
      send(res, 200, await previewCategoryPresets(db, url.searchParams.get("keywords") === "1"));
    },
  },
  {
    method: "POST",
    pattern: "/api/categories/auto-apply",
    handle: async ({ res, db }) => {
      send(res, 200, { ok: true, ...(await autoClassifyOrders(db, "all")) });
    },
  },
  {
    method: "POST",
    pattern: "/api/categories/reorder",
    handle: async ({ req, res, db }) => {
      const b = await body(req);
      const r = await reorderCategories(db, b.parentId, b.ids);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/categories/apply",
    handle: async ({ req, res, db }) => {
      const b = await body(req);
      const r = await applyCategory(db, b.orderIds, b.categoryId === undefined ? null : b.categoryId);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/categories\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const r = await updateCategory(db, match[1]!, await body(req));
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/categories\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const b = await body(req);
      const r = await deleteCategory(db, match[1]!, "moveTo" in b ? b.moveTo : undefined);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/categories\/([^/]+)\/merge$/,
    handle: async ({ req, res, db, match }) => {
      const r = await mergeCategory(db, match[1]!, (await body(req)).into);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/orders\/([^/]+)\/category$/,
    handle: async ({ req, res, db, match }) => {
      const b = await body(req);
      const r = await applyCategory(db, [match[1]!], b.categoryId === undefined ? null : b.categoryId);
      if (!r.ok) return sendFail(res, r);
      send(res, 200, r);
    },
  },
];
