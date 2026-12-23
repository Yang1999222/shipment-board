/**
 * v3.7 旧数据统一写法（帮手不能用）。
 *
 *   GET  /api/tidy/names   → TidyNames：会改什么，不写库
 *   POST /api/tidy/names   TidyNamesBody → TidyNamesResult
 */
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { applyTidyNames, previewTidyNames } from "../services/tidyNames.ts";

export const tidyNamesRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/tidy/names",
    handle: async ({ res, db }) => send(res, 200, await previewTidyNames(db)),
  },
  {
    method: "POST",
    pattern: "/api/tidy/names",
    handle: async ({ req, res, db }) => {
      const r = await applyTidyNames(db, await readBody(req).catch(() => null));
      send(res, r.ok ? 200 : r.status, r);
    },
  },
];
