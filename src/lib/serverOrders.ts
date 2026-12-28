import type { FilterTag, Shipment, ShipmentStep, Tone } from "../types.ts";
import { nameLabels, platformName, realCarrier } from "../../shared/domain/names.ts";
import type { ApiOrder, ApiPackage } from "./ordersApi.ts";
import { formatMoney, packedView, resolveTicketTitle } from "./ticketTitle.ts";
import { describeCny } from "./fxApi.ts";

const STATUS_META: Record<
  string,
  { tone: Tone; filterTag: FilterTag; pct: number }
> = {
  待发货: { tone: "neutral", filterTag: "active", pct: 20 },
  运输中: { tone: "accent", filterTag: "active", pct: 55 },
  待取件: { tone: "warning", filterTag: "active", pct: 85 },
  待集运: { tone: "warning", filterTag: "active", pct: 75 },
  部分签收: { tone: "warning", filterTag: "active", pct: 70 },
  已签收: { tone: "success", filterTag: "done", pct: 100 },
  已取消: { tone: "neutral", filterTag: "done", pct: 0 },
  待核实: { tone: "danger", filterTag: "watch", pct: 40 },
};

function stageLabel(stage: string): string {
  switch (stage) {
    case "delivered":
      return "已签收";
    case "at_warehouse":
      return "待集运";
    case "awaiting_pickup":
      return "待取件";
    case "in_transit":
      return "运输中";
    case "pending_ship":
      return "待发货";
    case "cancelled":
      return "已取消";
    default:
      return stage;
  }
}

function asIso(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  try {
    return value.toISOString();
  } catch {
    return String(value);
  }
}

/** Expand one API order into board cards (one card per package, or one if none). */
export function apiOrderToShipments(order: ApiOrder): Shipment[] {
  const meta = STATUS_META[order.status] || STATUS_META["运输中"]!;
  const itemNames = (order.items || [])
    .map((it) => String(it.name || "").trim())
    .filter(Boolean);
  const { title: name, product: itemName } = resolveTicketTitle({
    itemName: itemNames[0] || null,
    notes: order.notes,
    platform: platformName(order.platform),
    orderNo: order.orderNo,
  });
  const products = itemNames.length
    ? itemNames
    : itemName
      ? [itemName]
      : [];
  const amountLabel = formatMoney(order.amount, order.currency);
  const etaManual = Boolean((order.fieldLocks as Record<string, { locked?: boolean }> | null | undefined)?.expectedDeliveryDate?.locked);
  const packages: ApiPackage[] = order.packages?.length
    ? order.packages
    : [
        {
          id: `${order.id}-none`,
          carrier: null,
          trackingNo: null,
          stage: order.status === "已取消" ? "cancelled" : "pending_ship",
          latestSummary: order.latestSummary,
          expectedDeliveryDate: order.expectedDeliveryDate,
        },
      ];

  const expectedItemUnits = order.items?.length
    ? order.items.reduce((n, it) => n + Math.max(0, Number(it.quantity) || 0), 0)
    : null;

  return packages.map((pkg, at) => {
    const carrier = realCarrier(pkg.carrier, pkg.trackingNo);
    const carrierDisp = [carrier, pkg.trackingNo].filter(Boolean).join(" · ") || "—";
    // Prefer package stage for board card status (manual complete updates stage first)
    const stageStatus = stageLabel(pkg.stage);
    // Coverage-gated order statuses must win over a single delivered package card.
    const coverageGate =
      order.status === "部分签收" || order.status === "待核实";
    const statusLabel = coverageGate
      ? order.status
      : STATUS_META[stageStatus]
        ? stageStatus
        : order.status || stageStatus;
    const statusMeta = STATUS_META[statusLabel] || STATUS_META[stageStatus] || meta;
    const steps: ShipmentStep[] = [
      {
        title: pkg.latestSummary || order.latestSummary || "已写入服务端",
        detail: stageStatus,
        state: pkg.stage === "delivered" ? "done" : "current",
      },
    ];
    return {
      id: `${order.id}:${pkg.id}`,
      pageId: `server-${order.id}-${pkg.id}`,
      notionUrl: "",
      name,
      item: itemName || products[0] || "",
      products,
      platform: platformName(order.platform),
      orderId: order.orderNo || "",
      carrier: carrierDisp,
      carrierName: carrier,
      trackingNo: pkg.trackingNo || "",
      status: statusLabel,
      tone: statusMeta.tone,
      filterTag: statusMeta.filterTag,
      pct: statusMeta.pct,
      latest: pkg.latestSummary || order.latestSummary || "服务端订单",
      // 还没有包裹的单，上面补的那一行用的是订单的动态，不是包裹的
      packageLatest: (order.packages?.length && pkg.latestSummary) || "",
      // Stale triage / RecentUpdates must use logistics event time, not order.updatedAt
      // (poll/refresh bumps write clocks even when no new track nodes arrive).
      eventAt: asIso(pkg.lastEventAt),
      trackingSince: asIso(pkg.trackingSince) || null,
      ...(pkg.doneByHand ? { doneByHand: true } : {}),
      // v2.19.0：订单上手动设定的预计送达（字段锁）优先于包裹自带的日期。
      eta: (etaManual ? order.expectedDeliveryDate : pkg.expectedDeliveryDate || order.expectedDeliveryDate) || "",
      amount: amountLabel,
      amountCny: describeCny(order.amountCny),
      amountCnyValue: order.amountCny && Number.isFinite(Number(order.amountCny.cny)) ? Number(order.amountCny.cny) : null,
      orderedAt: asIso(order.orderedAt),
      recordedAt: asIso(order.createdAt),
      // Keep full notes (incl. long product titles); do not run title sanitizer.
      note: String(order.notes || "").trim(),
      remark: String(order.remark || "").trim(),
      tagIds: order.tagIds?.length ? order.tagIds : undefined,
      categoryId: order.categoryId || undefined,
      mailUrl: "",
      steps,
      source: "server",
      serverOrderId: order.id,
      serverPackageId: pkg.id.endsWith("-none") ? undefined : pkg.id,
      packageNo: at + 1,
      packageTotal: packages.length,
      packageStage: pkg.stage,
      orderStatus: order.status,
      fulfillmentConfirmedAt: asIso(order.fulfillmentConfirmedAt) || null,
      fulfillmentConfirmedBy: order.fulfillmentConfirmedBy || null,
      expectedItemUnits,
      fieldLocks: order.fieldLocks || null,
      rowVersion: order.rowVersion ?? 1,
      ...packedView(order.items, pkg),
    };
  });
}

const shipmentsByOrder = new WeakMap<ApiOrder, Shipment[]>();

/**
 * apiOrderToShipments, memoised per order object. After a single-order patch
 * the other 1999 orders are the same objects, so the ledger only rebuilds the
 * rows of the order that changed.
 */
export function apiOrderToShipmentsCached(order: ApiOrder): Shipment[] {
  let rows = shipmentsByOrder.get(order);
  if (!rows) {
    rows = apiOrderToShipments(order);
    shipmentsByOrder.set(order, rows);
  }
  return rows;
}

/** 认不出的平台、承运商只差大小写和空格的，整个看板用同一种写法（最多的那种）；没变的行还是原来的对象。 */
export function withSameNames(rows: Shipment[]): Shipment[] {
  const platformOf = nameLabels("platform", rows.map((s) => s.platform));
  const carrierOf = nameLabels("carrier", rows.map((s) => s.carrierName));
  return rows.map((s) => {
    const platform = platformOf(s.platform);
    const name = carrierOf(s.carrierName);
    if (platform === s.platform && name === (s.carrierName ?? "")) return s;
    return { ...s, platform, carrierName: name, carrier: [name, s.trackingNo].filter(Boolean).join(" · ") || "—" };
  });
}
