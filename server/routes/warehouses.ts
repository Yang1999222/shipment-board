/**
 * 转运仓库（v2.18.0）。
 *
 *   GET   /api/warehouses           → {warehouses}
 *   POST  /api/warehouses           {code, name, forwarder?, country, city, address, recipient, phone,
 *                                    freeDays, overdueFee, overdueCurrency?, noteTemplate?, rate?, active?} → 201 {warehouse}
 *                                  rate = {currency, firstKg, firstFee, stepKg, stepFee, serviceFee?} | null（v2.50.0）
 *   PATCH /api/warehouses/:id       同上任意字段（code 不能改）→ {warehouse}
 */
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { createWarehouse, listWarehouses, updateWarehouse } from "../services/warehouses.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const warehouseRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/warehouses",
    handle: async ({ res, db }) => {
      send(res, 200, { ok: true, warehouses: await listWarehouses(db) });
    },
  },
  {
    method: "POST",
    pattern: "/api/warehouses",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await createWarehouse(db, body && typeof body === "object" ? body : {});
      if (r.ok) send(res, 201, r);
      else send(res, r.status, r);
    },
  },
  {
    method: "PATCH",
    pattern: /^\/api\/warehouses\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) {
        send(res, 404, { ok: false, code: "not_found", message: "仓库不存在" });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await updateWarehouse(db, id, body && typeof body === "object" ? body : {});
      if (r.ok) send(res, 200, r);
      else send(res, r.status, r);
    },
  },
];
