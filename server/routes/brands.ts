/**
 * v3 品牌（M8）。
 *
 *   GET  /api/brands               → BrandsData
 *   POST /api/brands               { name, aliases?, unsoldDays? } → 201
 *   PUT  /api/brands/:id           { name?, aliases?, unsoldDays? }
 *   POST /api/brands/:id/merge     { into }
 *   POST /api/brands/:id/ignore | /restore   「这不是品牌」和恢复
 *   POST /api/stock/brand          SetBrandBody：给货定品牌，同名商品以后沿用
 * 写接口都返回最新的 BrandsData（/api/stock/brand 除外）。
 */
import type { SetBrandBody } from "../../shared/contracts/brands.ts";
import { readBody, send } from "../http/respond.ts";
import type { Route, RouteContext } from "../http/router.ts";
import { createBrand, listBrands, mergeBrand, setBrandIgnored, setProductBrand, updateBrand, type BrandFail } from "../services/brands.ts";
import { ensureStock } from "../services/stock/reconcile.ts";

const bodyOf = async (ctx: RouteContext) => ((await readBody(ctx.req).catch(() => ({}))) || {}) as Record<string, unknown>;

async function reply(ctx: RouteContext, r: { ok: true; units?: number } | BrandFail, status = 200) {
  if (!r.ok) return send(ctx.res, r.status, r);
  await ensureStock(ctx.db);
  send(ctx.res, status, { ...(await listBrands(ctx.db)), ...(r.units === undefined ? {} : { moved: r.units }) });
}

export const brandRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/brands",
    handle: async (ctx) => reply(ctx, { ok: true }),
  },
  {
    method: "POST",
    pattern: "/api/brands",
    handle: async (ctx) => reply(ctx, await createBrand(ctx.db, await bodyOf(ctx)), 201),
  },
  {
    method: "PUT",
    pattern: /^\/api\/brands\/([^/]+)$/,
    handle: async (ctx) => reply(ctx, await updateBrand(ctx.db, ctx.match[1]!, await bodyOf(ctx))),
  },
  {
    method: "POST",
    pattern: /^\/api\/brands\/([^/]+)\/merge$/,
    handle: async (ctx) => reply(ctx, await mergeBrand(ctx.db, ctx.match[1]!, (await bodyOf(ctx)).into)),
  },
  {
    method: "POST",
    pattern: /^\/api\/brands\/([^/]+)\/ignore$/,
    handle: async (ctx) => reply(ctx, await setBrandIgnored(ctx.db, ctx.match[1]!, true)),
  },
  {
    method: "POST",
    pattern: /^\/api\/brands\/([^/]+)\/restore$/,
    handle: async (ctx) => reply(ctx, await setBrandIgnored(ctx.db, ctx.match[1]!, false)),
  },
  {
    method: "POST",
    pattern: "/api/stock/brand",
    handle: async (ctx) => {
      await ensureStock(ctx.db);
      const r = await setProductBrand(ctx.db, (await bodyOf(ctx)) as SetBrandBody);
      send(ctx.res, r.ok ? 200 : r.status, r);
    },
  },
];
