/**
 * 我的转运（v2.9.0）。
 *
 *   GET /api/forwarding                 → {forwarders:[{id,name}], packages:{packageId: PackageForwarding}}
 *                                         + routes:{packageId: {route, how}}（v3：没列出的是自动判断的直邮）
 *   PUT /api/forwarding/:packageId      {forwarder: id | null, warehouse?}
 *   PUT /api/forwarding/:packageId/route {route: "direct" | "forwarding" | null}（null = 改回自动判断）
 *   POST /api/forwarding/add-package   {trackingNo, forwarder?, warehouse?, productName?, platform?, orderId?, reuseImageId?, savePreset?}（v2.16.0 / v2.28.0）
 *   GET    /api/product-presets         → {presets（常用商品，≤8）, history（历史商品，同名合并）}（v2.28.0）
 *   POST   /api/product-presets         {name, platform?, forwarder?, warehouse?} 存为常用商品
 *   DELETE /api/product-presets/:id     从常用商品里去掉（历史不受影响）
 *   GET /api/forwarding/inbound?ids=a,b  → {inbound:{packageId:{weightKg, inboundAt, inboundFrom}}}（v2.35.0 合箱预览，≤200 个）
 *   PUT /api/forwarding/:packageId/inbound {weightKg?, inboundAt?}（null / "" 清空；入仓时间清空 = 按轨迹算）
 */
import { autoClassifyOrders } from "../services/categories.ts";
import { autoTagOrders } from "../services/tags.ts";
import { cachedRead } from "../http/readCache.ts";
import type { Route } from "../http/router.ts";
import { addTrackedPackage } from "../services/addPackage.ts";
import { deletePreset, productReuseView, savePreset } from "../services/productReuse.ts";
import { readBody, send, sendPrepared } from "../http/respond.ts";
import { INBOUND_MAX_IDS, listPackageInbound, setPackageInbound } from "../services/packageInbound.ts";
import {
  FORWARDERS,
  isForwarderId,
  listPackageForwarding,
  setPackageForwarding,
} from "../services/forwarding.ts";
import { inboundDays } from "../services/inboundDay.ts";
import { listPackageRoutes, setPackageRoute } from "../services/packageRoute.ts";
import { isPackageRoute } from "../../shared/domain/packageRoute.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const forwardingRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/forwarding/inbound",
    handle: async ({ res, db, url }) => {
      const ids = (url.searchParams.get("ids") || "").split(",").map((x) => x.trim()).filter((x) => UUID.test(x));
      if (ids.length > INBOUND_MAX_IDS) {
        send(res, 400, { ok: false, code: "too_many", message: `一次最多 ${INBOUND_MAX_IDS} 个包裹` });
        return;
      }
      send(res, 200, { ok: true, inbound: await listPackageInbound(db, ids) });
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/forwarding\/([^/]+)\/inbound$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) {
        send(res, 404, { ok: false, code: "not_found", message: "包裹不存在" });
        return;
      }
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      const r = await setPackageInbound(db, id, body);
      send(res, r.ok ? 200 : r.code === "not_found" ? 404 : 400, r);
    },
  },
  {
    method: "GET",
    pattern: "/api/product-presets",
    handle: async ({ res, db }) => {
      // v2.60.2：5000 单时每次现算约 100 ms；数据没变就回上次的结果（按写入计数）。
      await sendPrepared(res, 200, await cachedRead(db, "product-presets", () => productReuseView(db)));
    },
  },
  {
    method: "POST",
    pattern: "/api/product-presets",
    handle: async ({ req, res, db }) => {
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      const r = await savePreset(db, { ...body, name: body.name });
      send(res, r.ok ? 200 : 400, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/product-presets\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id) || !(await deletePreset(db, id))) {
        send(res, 404, { ok: false, code: "not_found", message: "没有这个常用商品" });
        return;
      }
      send(res, 200, { ok: true });
    },
  },
  {
    // v2.16.0 我的转运 · 添加包裹：只要单号；单号已在追踪返回 409 和那个包裹。
    method: "POST",
    pattern: "/api/forwarding/add-package",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await addTrackedPackage(db, body);
      // v2.44.0 新包裹按商品名打转运标签（失败不影响添加）
      if (r.ok && r.orderId) await autoTagOrders(db, [r.orderId]).catch(() => undefined);
      if (r.ok && r.orderId) await autoClassifyOrders(db, [r.orderId]).catch(() => undefined);
      if (r.ok) send(res, 201, r);
      else send(res, r.code === "exists" ? 409 : r.code === "order_not_found" ? 404 : 400, r);
    },
  },
  {
    method: "GET",
    pattern: "/api/forwarding",
    handle: async ({ res, db }) => {
      // v2.17.1：数据没变就回上次的结果（按写入计数，和 GET /api/orders 同一套）。
      const body = await cachedRead(db, "forwarding", async () => {
        const found = await listPackageForwarding(db);
        return {
          ok: true,
          forwarders: FORWARDERS.map(({ id, name }) => ({ id, name })),
          packages: Object.fromEntries(found),
          routes: await listPackageRoutes(db, found),
          warehoused: Object.fromEntries(await inboundDays(db)),
        };
      });
      await sendPrepared(res, 200, body);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/forwarding\/([^/]+)\/route$/,
    handle: async ({ req, res, db, match }) => {
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      if (body.route !== null && !isPackageRoute(body.route)) {
        send(res, 400, { ok: false, code: "invalid_field", message: "到货方式只能选直邮或转运" });
        return;
      }
      const ok = UUID.test(match[1]!) && (await setPackageRoute(db, match[1]!, body.route));
      send(res, ok ? 200 : 404, ok ? { ok: true } : { ok: false, code: "not_found", message: "包裹不存在" });
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/forwarding\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      const body = (await readBody(req)) as Record<string, unknown>;
      const forwarder = body.forwarder === null || body.forwarder === "" ? null : body.forwarder;
      if (forwarder !== null && !isForwarderId(forwarder)) {
        send(res, 400, { ok: false, code: "invalid_field", message: "不认识这个转运商" });
        return;
      }
      if (body.warehouse != null && typeof body.warehouse !== "string") {
        send(res, 400, { ok: false, code: "invalid_field", message: "仓库要是文字" });
        return;
      }
      const ok = UUID.test(id) && (await setPackageForwarding(db, id, { forwarder, warehouse: body.warehouse as string | null }));
      send(res, ok ? 200 : 404, ok ? { ok: true } : { ok: false, code: "not_found", message: "包裹不存在" });
    },
  },
];
