/**
 * 转运商信里的费用（帮手 403：不标 helper）。
 *
 *   GET  /api/tidy/forwarder-fees   → {items: ForwarderFee[]}
 *   POST /api/tidy/forwarder-fees   {apply?: mailIds, skip?: mailIds} 记成转运费 / 不用记
 */
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { forwarderFees, resolveForwarderFees } from "../services/forwarderFees.ts";
import { ensureStock } from "../services/stock/reconcile.ts";

export const forwarderFeeRoutes: Route[] = [
  { method: "GET", pattern: "/api/tidy/forwarder-fees", handle: async ({ res, db }) => send(res, 200, { ok: true, items: await forwarderFees(db) }) },
  {
    method: "POST",
    pattern: "/api/tidy/forwarder-fees",
    handle: async ({ req, res, db }) => {
      const r = await resolveForwarderFees(db, ((await readBody(req)) || {}) as Record<string, unknown>);
      if (r.ok && r.added) await ensureStock(db);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
];
