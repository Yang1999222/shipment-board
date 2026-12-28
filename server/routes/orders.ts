/** orders routes (moved verbatim from the old server/index.ts if-chain). */
import { autoClassifyOrders } from "../services/categories.ts";
import { autoTagOrders } from "../services/tags.ts";
import { backfillOrderRates } from "../services/bill.ts";
import { fillOrderDays } from "../services/mailIngest/orderDays.ts";
import { setOrderPoints } from "../services/orderPoints.ts";
import { type CheckedParcel, checkNewParcels, newOrderLines } from "../../shared/domain/newParcels.ts";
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
  cancelOrder,
  undoCancel,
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
import { addNumbered } from "../services/orders/addByHand.ts";
import { readParcels, saveParcels } from "../services/orders/parcels.ts";
import { refreshPackageTrackAfterLink } from "../services/trackRefresh.ts";
import { ensureStock } from "../services/stock/reconcile.ts";
import { isUuid } from "../services/trash.ts";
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

/** 「包裹和商品」照库存里的件说哪件在哪个包裹：读之前先对账。对不上不耽误读和存。 */
const seatStock = (db: AppDb) => ensureStock(db).catch((err) => console.error("[包裹和商品] 对账失败", err instanceof Error ? err.message : err));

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
      // v3.11.0 一次填几个包裹：商品写在各自的包裹里，和 items / package 只能用一种
      let parcels: CheckedParcel[] | undefined;
      let proposed = body;
      if (body.parcels != null) {
        const checked = body.items != null || body.package != null ? { ok: false as const, message: "填了 parcels 就不要再填 items 和 package" } : checkNewParcels(body.parcels, fields.currency);
        if (!checked.ok) {
          send(res, 400, { ok: false, code: "invalid_field", field: "parcels", message: checked.message });
          return;
        }
        parcels = checked.parcels;
        fields.currency ??= checked.currency;
        // 进核实队列的，那边按 items 和 package 列出来
        proposed = { ...body, currency: fields.currency, parcels, items: newOrderLines(parcels).map((l) => ({ name: l.name, quantity: l.quantity, unitPrice: l.unitPrice ?? undefined })), package: parcels.find((p) => p.trackingNo) };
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
        parcels,
        actor: currentActor(),
      });
      if (result.conflict === "duplicate_merge_key") {
        const review = await createReviewItem(db, {
          reason: "duplicate_merge_key",
          candidates: result.existing
            ? [{ id: result.existing.id, mergeKey: result.existing.mergeKey }]
            : [],
          proposed,
          actor: currentActor(),
        });
        send(res, 409, {
          ok: false,
          conflict: result.conflict,
          message: "看板里已经有这个订单号，没有新建。到核实队列里选是不是同一单",
          existing: result.existing,
          reviewItemId: review.id,
        });
        return;
      }
      if (result.conflict === "ambiguous_merge_key") {
        const review = await createReviewItem(db, {
          reason: "ambiguous_merge_key",
          candidates: (result.existingIds || []).map((id) => ({ id })),
          proposed,
          actor: currentActor(),
        });
        send(res, 409, {
          ok: false,
          conflict: result.conflict,
          message: "这个订单号在看板里有好几张单，没有新建。到核实队列里选是哪一张",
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
      // 一次填了几个包裹的：有单号的马上各查一次，不等它
      if (parcels && parcels.length > 1) for (const p of (result.order as { packages?: { id: string; trackingNo?: string | null }[] } | undefined)?.packages ?? []) if (p.trackingNo) void refreshPackageTrackAfterLink(db, p.id, { actor: currentActor() });
      send(res, 201, { ok: true, order: result.order, package: result.package });
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/orders\/(?!duplicates$)([^/]+)$/, // duplicates 在 routes/duplicates.ts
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
  // v3.11.0 一单几个包裹：各自的单号、装着哪几件、每件多少钱。带价格，帮手看不到
  {
    method: "GET",
    pattern: /^\/api\/orders\/([^/]+)\/parcels$/,
    handle: async ({ res, db, match }) => {
      if (isUuid(match[1])) await seatStock(db);
      const r = isUuid(match[1]) ? await readParcels(db, match[1]) : ({ ok: false, status: 404, message: "订单不存在" } as const);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/orders\/([^/]+)\/parcels$/,
    handle: async ({ req, res, db, match }) => {
      const body = await readBody(req);
      if (isUuid(match[1])) await seatStock(db);
      const r = isUuid(match[1]) ? await saveParcels(db, match[1], body) : ({ ok: false, status: 404, message: "订单不存在" } as const);
      if (!r.ok) return send(res, r.status, r);
      // 件刚换了包裹：对完账再读，不然页面上还显示在原来的包裹里
      await seatStock(db);
      const now = await readParcels(db, match[1]!);
      // 新单号马上各查一次，不等它
      for (const id of r.tracked) void refreshPackageTrackAfterLink(db, id, { actor: currentActor() });
      send(res, 200, { ok: true, view: now.ok ? now.view : r.view, added: r.added, tracked: r.tracked, order: await getOrder(db, match[1]) });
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
    // v3.7.1：没有取消，恢复。body { itemIds?: string[] }，不给就是全部
    method: "POST",
    pattern: /^\/api\/orders\/([^/]+)\/cancel\/undo$/,
    handle: async ({ req, res, db, match }) => {
      const { itemIds } = (await readBody(req)) as Record<string, unknown>;
      if (itemIds !== undefined && !(Array.isArray(itemIds) && itemIds.length && itemIds.every((id) => typeof id === "string" && isUuid(id)))) {
        send(res, 400, { ok: false, message: "商品编号不对" });
        return;
      }
      const result = await undoCancel(db, match[1]!, itemIds as string[] | undefined);
      send(res, result.ok ? 200 : 409, result);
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
      // 换了订单号、下单日期空着的：按新号的确认信记上
      if (result.ok && patch.orderNo && !result.order?.orderedAt && (await fillOrderDays(db).catch(() => 0))) {
        result.order = await getOrder(db, orderPatchMatch[1]!);
        void backfillOrderRates(db);
      }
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
        const input = {
          carrier: body.carrier as string | undefined,
          stage: body.stage as
            | "pending_ship"
            | "in_transit"
            | "awaiting_pickup"
            | "delivered"
            | "cancelled"
            | "unknown"
            | undefined,
          linkSource: (body.linkSource as string) || "manual",
        };
        const trackingNo = typeof body.trackingNo === "string" ? body.trackingNo.trim() : "";
        const added = trackingNo ? await addNumbered(db, resolved.orderId, { ...input, trackingNo }) : { ok: true as const, pkg: await linkPackage(db, resolved.orderId, input) };
        if (!added.ok) {
          send(res, 409, added);
          return;
        }
        const { pkg } = added;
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
      send(res, result.ok ? 200 : "code" in result ? 409 : 404, result);
      return;
    },
  },
];
