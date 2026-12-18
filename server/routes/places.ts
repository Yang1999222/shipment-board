/**
 * 自定义地名（v2.23.0，运输地图「认不出的地名」）。
 *
 *   GET    /api/places/unknown        → 认不出的地名报告
 *   GET    /api/places/custom         → 已加的自定义地名
 *   POST   /api/places/custom         {alias, placeKey} | {alias, label, lat, lon, country} | {alias, ignored: true}
 *   DELETE /api/places/custom/:id
 */
import type { Route } from "../http/router.ts";
import { cachedRead } from "../http/readCache.ts";
import { readBody, send, sendPrepared } from "../http/respond.ts";
import { shanghaiDay } from "../services/eta.ts";
import { addCustomPlace, listCustomPlaces, placeWordsReport, removeCustomPlace } from "../services/customPlaces.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const placeRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/places/unknown",
    handle: async ({ res, db }) => {
      // v2.60.2：5000 单时每次扫 180 天轨迹约 160 ms；数据没变、同一天就回上次的结果。
      const day = shanghaiDay(Date.now());
      await sendPrepared(res, 200, await cachedRead(db, `places-unknown:${day}`, () => placeWordsReport(db)));
    },
  },
  {
    method: "GET",
    pattern: "/api/places/custom",
    handle: async ({ res, db }) => {
      send(res, 200, { ok: true, places: await listCustomPlaces(db) });
    },
  },
  {
    method: "POST",
    pattern: "/api/places/custom",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      const r = await addCustomPlace(db, body);
      if (r.ok) send(res, 201, r);
      else send(res, r.status, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/places\/custom\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (UUID.test(id) && (await removeCustomPlace(db, id))) send(res, 200, { ok: true });
      else send(res, 404, { ok: false, code: "not_found", message: "没有这个地名" });
    },
  },
];
