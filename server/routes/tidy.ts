/** v3.7 数据整理。GET /api/tidy → TidySummary（管理员、成员；帮手 403）。 */
import { send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { tidySummary } from "../services/tidy.ts";

export const tidyRoutes: Route[] = [{ method: "GET", pattern: "/api/tidy", handle: async (ctx) => send(ctx.res, 200, await tidySummary(ctx.db)) }];
