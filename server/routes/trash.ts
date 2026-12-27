/**
 * v2.31.0 删除运单 · 最近删除（server/services/trash.ts）。
 *
 *   POST /api/shipments/delete  {items:[{orderId, packageId?, stageLabel?}], withBill?}
 *                               → {ok, deleted:[TrashEntry], missing}
 *                               → 409 stock_in_use：有件已上架、卖过或出库，整批都没删（v3.1；v3.11 起只删一个包裹也看里面的件）
 *   POST /api/shipments/delete/preview  {items} → {ok, preview}：删之前先看是不是整单都删、包裹上记着多少钱，什么都不改（v3.11）
 *   GET  /api/trash             → {ok, days, items:[TrashEntry]}
 *   POST /api/trash/restore     {ids}        → {ok, restored, failed:[{id,title,reason}], notes:[{id,title,note}]}
 *                               notes：恢复成了，但和删之前有一处不一样（包裹已经没了、看板上还有一张同号的）
 *   POST /api/trash/purge       {ids} | {all:true}  → {ok, purged}（不可撤销）
 *                               → 409 merged_inside：里面还合着别的单，没有一起勾上（v3.7）
 */
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { currentActor, requireAdmin } from "../identity.ts";
import { previewDelete } from "../services/deletePreview.ts";
import { deleteShipments, listTrash, purgeTrash, restoreTrash, type TrashTarget } from "../services/trash.ts";

type Body = Record<string, unknown>;

export const trashRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/api/shipments/delete",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Body;
      const items = Array.isArray(body.items) ? (body.items as TrashTarget[]) : [];
      const r = await deleteShipments(db, items, { withBill: body.withBill === true, actor: currentActor() });
      send(res, r.ok ? 200 : r.code === "stock_in_use" ? 409 : 400, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/shipments/delete/preview",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Body;
      const r = await previewDelete(db, Array.isArray(body.items) ? (body.items as TrashTarget[]) : []);
      send(res, r.ok ? 200 : 400, r);
    },
  },
  {
    method: "GET",
    pattern: "/api/trash",
    handle: async ({ res, db }) => {
      send(res, 200, await listTrash(db));
    },
  },
  {
    method: "POST",
    pattern: "/api/trash/restore",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Body;
      const ids = Array.isArray(body.ids) ? (body.ids as string[]) : [];
      send(res, 200, await restoreTrash(db, ids, { actor: currentActor() }));
    },
  },
  {
    method: "POST",
    pattern: "/api/trash/purge",
    handle: async ({ req, res, db }) => {
      const rawBody = await readBody(req);
      const body =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? (rawBody as Body)
          : {};
      if (body.all === true) {
        if (!requireAdmin(res)) return;
        send(res, 200, await purgeTrash(db, "all", { actor: currentActor() }));
        return;
      }
      const ids = Array.isArray(body.ids) ? (body.ids as string[]) : [];
      if (!ids.length) {
        send(res, 400, { ok: false, code: "bad_request", message: "没有要永久删除的运单" });
        return;
      }
      const r = await purgeTrash(db, ids, { actor: currentActor() });
      if (r.ok) send(res, 200, r);
      else send(res, r.status, { ok: false, code: "merged_inside", message: r.message });
    },
  },
];
