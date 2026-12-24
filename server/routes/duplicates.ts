/**
 * v3.7 重复的订单。
 *
 *   GET  /api/orders/duplicates        同一个订单号建了几张的，一组一组列出来
 *   POST /api/orders/duplicates/keep   {orderIds} 看过了，不是重复的，以后不再列
 *   POST /api/orders/merge             {keepId, dropIds, itemsFrom?, separateIds?} 合成一张（合掉的在「最近删除」里留 30 天）
 *
 * 帮手都不能用（没标 helper，一律 403）。
 */
import type { MergeOrdersBody } from "../../shared/contracts/duplicates.ts";
import type { Route, RouteContext } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { duplicateGroups, keepDuplicates } from "../services/orders/duplicates.ts";
import { mergeOrders } from "../services/orders/merge.ts";

const bodyOf = async (ctx: RouteContext) => {
  const b = (await readBody(ctx.req)) as unknown;
  return (b && typeof b === "object" && !Array.isArray(b) ? b : {}) as Record<string, unknown>;
};
const reply = (ctx: RouteContext, r: { ok: boolean; status?: number }) => send(ctx.res, r.ok ? 200 : (r.status ?? 400), r);

export const duplicateRoutes: Route[] = [
  { method: "GET", pattern: "/api/orders/duplicates", handle: async (ctx) => reply(ctx, { ok: true, groups: await duplicateGroups(ctx.db) } as { ok: boolean }) },
  { method: "POST", pattern: "/api/orders/duplicates/keep", handle: async (ctx) => reply(ctx, await keepDuplicates(ctx.db, (await bodyOf(ctx)).orderIds)) },
  { method: "POST", pattern: "/api/orders/merge", handle: async (ctx) => reply(ctx, await mergeOrders(ctx.db, (await bodyOf(ctx)) as Partial<Record<keyof MergeOrdersBody, unknown>>)) },
];
