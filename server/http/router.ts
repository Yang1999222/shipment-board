/**
 * Minimal route table for the board API (replaces the old 1300-line if-chain).
 * A route matches on method + exact path or RegExp; its handler gets the
 * capture groups in `match`. Routes are tried in order, and a handler that
 * returns without responding lets matching continue (same as the old chain).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppDb } from "../db/client.ts";
import { currentIdentity, requireAdmin } from "../identity.ts";
import { isResponding, send } from "./respond.ts";

export type RouteContext = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  db: AppDb;
  /** Capture groups for RegExp routes; `[path]` for exact routes. */
  match: RegExpMatchArray;
};

export type Route = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  pattern: string | RegExp;
  role?: "admin";
  /** v3.1 帮手能用的接口；没标的帮手一律 403。返回金额的要先过 projectForRole。 */
  helper?: true;
  handle: (ctx: RouteContext) => Promise<void>;
};

export function matchRoute(
  route: Route,
  method: string,
  path: string,
): RegExpMatchArray | null {
  if (route.method !== method) return null;
  if (typeof route.pattern === "string") {
    return route.pattern === path ? ([path] as RegExpMatchArray) : null;
  }
  return path.match(route.pattern);
}

/**
 * 帮手只能用标了 helper 的接口（v3.1，需求 §5.4）；认不出的角色也按帮手拦。
 * 没登录的（none）不归这里管：auth.ts 只放行健康检查、Google 跳回、webhook 这几个公开地址。
 */
function helperBlocked(route: Route, role: string): boolean {
  if (role === "admin" || role === "member" || role === "none") return false;
  return route.helper !== true;
}

/** Runs the first matching route(s). Returns true once a response was sent. */
export async function dispatch(
  routes: readonly Route[],
  ctx: Omit<RouteContext, "match">,
): Promise<boolean> {
  const method = (ctx.req.method || "GET").toUpperCase();
  for (const route of routes) {
    const match = matchRoute(route, method, ctx.path);
    if (!match) continue;
    // 逐条判断、碰到没标的就停：同一路径后面还有标了的也不放行。
    if (helperBlocked(route, currentIdentity().role)) {
      send(ctx.res, 403, { ok: false, code: "helper_forbidden", message: "帮手账号不能用这个功能" });
      return true;
    }
    if (route.role === "admin" && currentIdentity().role !== "admin") {
      requireAdmin(ctx.res);
      return true;
    }
    await route.handle({ ...ctx, match });
    if (ctx.res.headersSent || ctx.res.writableEnded || isResponding(ctx.res)) return true;
  }
  return false;
}
