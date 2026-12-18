/**
 * 预计送达（v2.19.0）。
 *
 *   GET  /api/packages/:id/eta            → {eta, manual, systemEta, estimate, usedDays, …}
 *   POST /api/orders/:id/eta/restore      {expectedVersion?} → {eta}
 *
 *   GET  /api/customs/ports                → 各口岸近 30 票清关用时（v2.46.0 运单详情焦点卡）
 *
 *   GET  /api/estimator/options            → 起运仓 / 承运商下拉（v2.21.0 送达估算）
 *   GET  /api/estimator/packages/:id       → 选了订单后预填
 *   POST /api/estimator  {origin, carrier, domesticCarrier, shipDate} → 估算
 *
 * 手动设定仍走 PATCH /api/orders/:id {expectedDeliveryDate, expectedVersion}（会加字段锁）。
 */
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { packageEta, restoreSystemEta } from "../services/eta.ts";
import { customsPorts } from "../services/customsPorts.ts";
import { estimateDelivery, estimatorDefaults, estimatorOptions, intlCarrierOf, packagePhases } from "../services/estimator.ts";
import { packages } from "../db/schema.ts";
import { eq } from "drizzle-orm";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const etaRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/customs/ports",
    handle: async ({ res, db }) => {
      send(res, 200, await customsPorts(db));
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/packages\/([^/]+)\/eta$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const view = UUID.test(id) ? await packageEta(db, id) : null;
      if (view) {
        // v2.21.0 三大段进度（只给看得出走转运、还没签收的包裹）
        let phases = null;
        if (!view.delivered) {
          const [pkg] = await db.select({ carrier: packages.carrier, stage: packages.stage }).from(packages).where(eq(packages.id, id));
          if (pkg && pkg.stage !== "cancelled") phases = await packagePhases(db, id, await intlCarrierOf(db, id, pkg.carrier));
        }
        send(res, 200, { ...view, phases });
      }
      else send(res, 404, { ok: false, code: "not_found", message: "包裹不存在" });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/eta\/restore$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) {
        send(res, 404, { ok: false, code: "not_found", message: "订单不存在" });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const v = body && typeof body.expectedVersion === "number" ? body.expectedVersion : undefined;
      const r = await restoreSystemEta(db, id, v);
      if (r.ok) send(res, 200, r);
      else send(res, r.status, r);
    },
  },
  // ---- v2.21.0 送达估算 ----
  {
    method: "GET",
    pattern: "/api/estimator/options",
    handle: async ({ res, db }) => {
      send(res, 200, await estimatorOptions(db));
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/estimator\/packages\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const d = UUID.test(id) ? await estimatorDefaults(db, id) : null;
      if (d) send(res, 200, d);
      else send(res, 404, { ok: false, code: "not_found", message: "包裹不存在" });
    },
  },
  {
    method: "POST",
    pattern: "/api/estimator",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : null);
      const shipDate = str(body.shipDate);
      if (shipDate && !/^\d{4}-\d{2}-\d{2}$/.test(shipDate)) {
        send(res, 400, { ok: false, code: "bad_date", message: "发货日期格式不对" });
        return;
      }
      send(
        res,
        200,
        await estimateDelivery(db, {
          origin: str(body.origin),
          carrier: str(body.carrier),
          domesticCarrier: str(body.domesticCarrier),
          shipDate,
        }),
      );
    },
  },
];
