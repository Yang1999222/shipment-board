/**
 * 运输地图（v2.22.0）。
 *
 *   GET /api/transit-map → 在途包裹的起运地 / 当前位置 / 目的地 / 经过的地方、最近物流、今天几条新物流
 */
import type { Route } from "../http/router.ts";
import { send } from "../http/respond.ts";
import { transitMap } from "../services/transitMap.ts";

export const transitMapRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/transit-map",
    handle: async ({ res, db }) => {
      send(res, 200, await transitMap(db));
    },
  },
];
