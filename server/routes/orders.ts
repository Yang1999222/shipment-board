/** orders routes (moved verbatim from the old server/index.ts if-chain). */
import { autoClassifyOrders } from "../services/categories.ts";
import { autoTagOrders } from "../services/tags.ts";
import { setOrderPoints } from "../services/orderPoints.ts";
import { checkOrderFields } from "../../src/domain/orderInput.ts";
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { errorResponse } from "../http/errors.ts";
import { readBody, send, sendPrepared } from "../http/respond.ts";
import { cachedRead, RawJson } from "../http/readCache.ts";
import { boardOrderListJson } from "../services/orders/listSnapshot.ts";
import {
  listAllocationsForOrder,
  replaceOrderAllocations,
} from "../services/allocations.ts";
import {
  createConsolidation,
  createSplit,
  getConsolidation,
} from "../services/consolidations.ts";
import {
  cancelOrder,
  confirmOrderFulfillment,
  createOrder,
  getOrder,
  linkPackage,
  listOrders,
  patchOrderFields,
  setOrderRemark,
  setOrderFxRate,
  resolveOrderRef,
  undoConfirmOrderFulfillment,
  unlinkPackageFromOrder,
  type OrderListView,
} from "../services/orders.ts";
import type { AppDb } from "../db/client.ts";
import { noteBoardListRead } from "../http/orderListWarmer.ts";
import {
  createReviewItem,
} from "../services/reviewItems.ts";



type CreateOrderItems = {
  name: string;
  quantity?: number;
  unitPrice?: string | number;
  sku?: string;
}[];

type CreateOrderPackage = {
  carrier?: string;
  trackingNo?: string;
  stage?:
    | "pending_ship"
    | "in_transit"
    | "awaiting_pickup"
    | "at_warehouse"
    | "delivered"
    | "cancelled"
    | "unknown";
};

/** 备注 must be text; null clears it. Objects / arrays / numbers are refused. */
function isRemarkValue(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/**
 * GET /api/orders 的结果：数据没变时直接回上次的（连 gzip），并发的相同请求只查一次
 * （server/http/readCache.ts）。server/http/orderListWarmer.ts 用同一个函数预热。
 */
export function orderListBody(db: AppDb, view: OrderListView, status?: string, platform?: string) {
  const key = `orders?view=${view}&status=${status ?? ""}&platform=${platform ?? ""}`;
  // 不带筛选的看板列表：写入后只重查变了的订单（v2.1.0，listSnapshot.ts）。
  if (view === "board" && !status && !platform) {
    return cachedRead(db, key, async () => new RawJson(await boardOrderListJson(db)));
  }
  return cachedRead(db, key, async () => ({
    ok: true,
    orders: await listOrders(db, { status, platform }, view),
  }));
}

export const ordersRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/orders",
    handle: async ({ res, url, db }) => {
      const status = url.searchParams.get("status") || undefined;
      const platform = url.searchParams.get("platform") || undefined;
      // ?view=board：看板页面只要它用到的列（v1.9.2）；不带就是全部列（脚本、导出）。
      const view = url.searchParams.get("view") === "board" ? "board" : "full";
      if (view === "board" && !status && !platform) noteBoardListRead();
      await sendPrepared(res, 200, await orderListBody(db, view, status, platform));
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/orders",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!body.platform || typeof body.platform !== "string") {
        send(res, 400, { ok: false, message: "platform 必填" });
        return;
      }
      if (body.remark !== undefined && !isRemarkValue(body.remark)) {
        send(res, 400, { ok: false, code: "invalid_remark", message: "remark 必须是文字" });
        return;
      }
      // v2.4.0: an unreadable date or amount is a 400 naming the field, not a crash.
      const fields = checkOrderFields(body);
      if (!fields.ok) {
        send(res, 400, { ok: false, code: "invalid_field", field: fields.field, message: fields.message });
        return;
      }
      const result = await createOrder(db, {
        platform: body.platform,
        accountKey: body.accountKey as string | undefined,
        orderNo: body.orderNo as string | undefined,
        orderedAt: fields.orderedAt ?? undefined,
        currency: fields.currency ?? undefined,
        amount: fields.amount ?? undefined,
        status: body.status as string | undefined,
        notes: body.notes as string | undefined,
        remark: body.remark as string | undefined,
        expectedDeliveryDate: fields.expectedDeliveryDate ?? undefined,
        items: body.items as CreateOrderItems,
        package: body.package as CreateOrderPackage,
        actor: currentActor(),
      });
      if (result.conflict === "duplicate_merge_key") {
        const review = await createReviewItem(db, {
          reason: "duplicate_merge_key",
          candidates: result.existing
            ? [{ id: result.existing.id, mergeKey: result.existing.mergeKey }]
            : [],
          proposed: body,
          actor: currentActor(),
        });
        send(res, 409, {
          ok: false,
          conflict: result.conflict,
          message: "合并键已存在，已入核实队列，请选择关联或拆分",
          existing: result.existing,
          reviewItemId: review.id,
        });
        return;
      }
      if (result.conflict === "ambiguous_merge_key") {
        const review = await createReviewItem(db, {
          reason: "ambiguous_merge_key",
          candidates: (result.existingIds || []).map((id) => ({ id })),
          proposed: body,
          actor: currentActor(),
        });
        send(res, 409, {
          ok: false,
          conflict: result.conflict,
          message: "发现多条相同合并键，已入核实队列",
          existingIds: result.existingIds,
          reviewItemId: review.id,
        });
        return;
      }
      // v2.44.0 新订单按关键词打转运标签（失败不影响建单）
      const newId = (result.order as { id?: string } | undefined)?.id;
      if (newId) await autoTagOrders(db, [newId]).catch(() => undefined);
      // v2.47.0 按关键词归到货物分类
      if (newId) await autoClassifyOrders(db, [newId]).catch(() => undefined);
      send(res, 201, { ok: true, order: result.order, package: result.package });
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/orders\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const orderMatch = match;
      const order = await getOrder(db, orderMatch[1]!);
      if (!order) {
        send(res, 404, { ok: false, message: "订单不存在" });
        return;
      }
      send(res, 200, { ok: true, order });
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/confirm-fulfillment$/,
    handle: async ({ req, res, db, match }) => {
      const fulfillMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const result = await confirmOrderFulfillment(db, fulfillMatch[1]!, {
        actor: currentActor(),
        note: body.note as string | undefined,
      });
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/orders\/([^/]+)\/allocations$/,
    handle: async ({ res, db, match }) => {
      const allocMatch = match;
      const rows = await listAllocationsForOrder(db, allocMatch[1]!);
      send(res, 200, { ok: true, allocations: rows });
      return;
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/orders\/([^/]+)\/allocations$/,
    handle: async ({ req, res, db, match }) => {
      const allocMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const raw = Array.isArray(body.allocations) ? body.allocations : [];
      const allocations = raw.map((row) => {
        const r =
          typeof row === "object" && row
            ? (row as Record<string, unknown>)
            : {};
        return {
          orderItemId: String(r.orderItemId || ""),
          packageId: String(r.packageId || ""),
          quantity: Number(r.quantity),
        };
      });
      const result = await replaceOrderAllocations(db, allocMatch[1]!, {
        allocations,
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 400, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/confirm-fulfillment\/undo$/,
    handle: async ({ req, res, db, match }) => {
      const undoFulfillMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const result = await undoConfirmOrderFulfillment(
        db,
        undoFulfillMatch[1]!,
        {
          actor: currentActor(),
          note: body.note as string | undefined,
        },
      );
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/cancel$/,
    handle: async ({ req, res, db, match }) => {
      const cancelMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const result = await cancelOrder(db, cancelMatch[1]!, {
        actor: currentActor(),
        note: body.note as string | undefined,
      });
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/consolidations",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const inbound = Array.isArray(body.inboundPackageIds)
        ? (body.inboundPackageIds as unknown[]).map(String)
        : [];
      const outbound =
        typeof body.outbound === "object" && body.outbound
          ? (body.outbound as Record<string, unknown>)
          : {};
      const result = await createConsolidation(db, {
        inboundPackageIds: inbound,
        outbound: {
          carrier: outbound.carrier as string | undefined,
          trackingNo: outbound.trackingNo as string | undefined,
          stage: outbound.stage as string | undefined,
        },
        forwarder: body.forwarder as string | undefined,
        consolidationNo: body.consolidationNo as string | undefined,
        warehouse: body.warehouse as string | undefined,
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 400, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/consolidations/split",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const partsRaw = Array.isArray(body.parts) ? body.parts : [];
      const parts = partsRaw.map((p) => {
        const row =
          typeof p === "object" && p ? (p as Record<string, unknown>) : {};
        return {
          carrier: row.carrier as string | undefined,
          trackingNo: row.trackingNo as string | undefined,
          stage: row.stage as string | undefined,
        };
      });
      const result = await createSplit(db, {
        parentPackageId: String(body.parentPackageId || ""),
        parts,
        forwarder: body.forwarder as string | undefined,
        consolidationNo: body.consolidationNo as string | undefined,
        warehouse: body.warehouse as string | undefined,
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 400, result);
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/consolidations\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const consolMatch = match;
      const found = await getConsolidation(db, consolMatch[1]!);
      if (!found) {
        send(res, 404, { ok: false, message: "合箱记录不存在" });
        return;
      }
      send(res, 200, { ok: true, ...found });
      return;
    },
  },
  {
    // v2.3.0：锁定 / 清除订单汇率。body { rate: "7.1234" | null }
    method: "PUT",
    pattern: /^\/api\/orders\/([^/]+)\/fx-rate$/,
    handle: async ({ req, res, db, match }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(body, "rate")) {
        send(res, 400, { ok: false, message: "缺少 rate（null 表示清除）" });
        return;
      }
      const result = await setOrderFxRate(db, match[1]!, body.rate, { actor: currentActor() });
      if (!result.ok) {
        send(res, result.message === "订单不存在" ? 404 : 400, result);
        return;
      }
      send(res, 200, result);
    },
  },
  {
    // 备注: the user's own note, separate from notes (mail product titles).
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/remark$/,
    handle: async ({ req, res, db, match }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(body, "remark")) {
        send(res, 400, { ok: false, message: "缺少 remark" });
        return;
      }
      if (!isRemarkValue(body.remark)) {
        send(res, 400, { ok: false, code: "invalid_remark", message: "remark 必须是文字（或 null 表示清空）" });
        return;
      }
      const result = await setOrderRemark(db, match[1]!, body.remark, {
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
  {
    // v2.17.0 金额与积分：积分部分（实付金额照旧走 PATCH）。
    method: "PUT",
    pattern: /^\/api\/orders\/([^/]+)\/points$/,
    handle: async ({ req, res, db, match }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await setOrderPoints(db, match[1]!, body);
      send(res, r.ok ? 200 : r.code === "invalid_field" ? 400 : 404, r);
    },
  },
  {
    method: "PATCH",
    pattern: /^\/api\/orders\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const orderPatchMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const fields = checkOrderFields(body);
      if (!fields.ok) {
        send(res, 400, { ok: false, code: "invalid_field", field: fields.field, message: fields.message });
        return;
      }
      const patch: Parameters<typeof patchOrderFields>[2] = {
        actor: currentActor(),
      };
      if (Object.prototype.hasOwnProperty.call(body, "notes")) {
        patch.notes = body.notes as string | null;
      }
      // v2.5.0: 详情页「编辑」
      if (Object.prototype.hasOwnProperty.call(body, "platform")) {
        patch.platform = typeof body.platform === "string" ? body.platform : "";
      }
      if (Object.prototype.hasOwnProperty.call(body, "orderNo")) {
        patch.orderNo = typeof body.orderNo === "string" ? body.orderNo : null;
      }
      if (Object.prototype.hasOwnProperty.call(body, "orderedAt")) {
        patch.orderedAt = fields.orderedAt ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(body, "itemName")) {
        patch.itemName = typeof body.itemName === "string" ? body.itemName : "";
      }
      if (Object.prototype.hasOwnProperty.call(body, "amount")) {
        patch.amount = fields.amount ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(body, "currency")) {
        patch.currency = fields.currency ?? null;
      } else if (fields.currency) {
        patch.currency = fields.currency; // read from the amount text, e.g. "$12"
      }
      if (Object.prototype.hasOwnProperty.call(body, "expectedDeliveryDate")) {
        patch.expectedDeliveryDate = fields.expectedDeliveryDate ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(body, "latestSummary")) {
        patch.latestSummary = body.latestSummary as string | null;
      }
      if (Array.isArray(body.unlock)) {
        patch.unlock = body.unlock as string[];
      }
      if (typeof body.expectedVersion === "number") {
        patch.expectedVersion = body.expectedVersion;
      }
      if (typeof body.reason === "string") {
        patch.reason = body.reason;
      }
      const result = await patchOrderFields(db, orderPatchMatch[1]!, patch);
      const code = result.ok
        ? 200
        : "conflict" in result && result.conflict
          ? 409
          : "code" in result && result.code === "invalid_field"
            ? 400
            : 404;
      send(res, code, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/packages$/,
    handle: async ({ req, res, db, match }) => {
      const linkMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const orderRef = decodeURIComponent(linkMatch[1]!);
      const resolved = await resolveOrderRef(db, orderRef);
      if (!resolved.ok) {
        send(res, 404, { ok: false, message: resolved.message });
        return;
      }
      try {
        const pkg = await linkPackage(db, resolved.orderId, {
          carrier: body.carrier as string | undefined,
          trackingNo: body.trackingNo as string | undefined,
          stage: body.stage as
            | "pending_ship"
            | "in_transit"
            | "awaiting_pickup"
            | "delivered"
            | "cancelled"
            | "unknown"
            | undefined,
          linkSource: (body.linkSource as string) || "manual",
        });
        const order = await getOrder(db, resolved.orderId);
        send(res, 201, { ok: true, package: pkg, order });
      } catch (err) {
        const failure = errorResponse(err, { fallbackStatus: 400 });
        send(res, failure.status, failure.body);
      }
      return;
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/orders\/([^/]+)\/packages\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const unlinkMatch = match;
      const orderRef = decodeURIComponent(unlinkMatch[1]!);
      const packageId = decodeURIComponent(unlinkMatch[2]!);
      const result = await unlinkPackageFromOrder(db, orderRef, packageId);
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
];
