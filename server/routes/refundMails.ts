/**
 * 退款信里写的钱（帮手 403：不标 helper）。记的那一步是 POST /api/stock/refunds/:orderId。
 *
 *   GET  /api/tidy/refund-mails   → {items: RefundHint[]}，还没记的；说会退、没到账的 done 是 false
 *   POST /api/tidy/refund-mails   {mailIds, skip}  不用记 / 撤销「不用记」
 */
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { refundHints, skipRefundMails } from "../services/refundMails.ts";
import { ensureStock } from "../services/stock/reconcile.ts";

export const refundMailRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/tidy/refund-mails",
    handle: async ({ res, db }) => {
      await ensureStock(db);
      send(res, 200, { ok: true, items: await refundHints(db) });
    },
  },
  {
    method: "POST",
    pattern: "/api/tidy/refund-mails",
    handle: async ({ req, res, db }) => {
      const r = await skipRefundMails(db, ((await readBody(req)) || {}) as Record<string, unknown>);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
];
