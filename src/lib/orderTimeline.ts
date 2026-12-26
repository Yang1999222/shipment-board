import type { Shipment, ShipmentStep } from "../types.ts";
import { FUTURE_GRACE_MS } from "../../shared/domain/packageLight.ts";
import { resolveTicketTitle } from "./ticketTitle.ts";
import { dateTimeFormat } from "./intlCache.ts";

export type ApiTimelineEvent = {
  id?: string;
  occurredAt?: string | Date | null;
  summary?: string | null;
  rawText?: string | null;
  eventType?: string | null;
};

export type ApiOrderDetail = {
  id: string;
  status?: string;
  fulfillmentConfirmedAt?: string | Date | null;
  fulfillmentConfirmedBy?: string | null;
  fieldLocks?: Record<string, unknown> | null;
  rowVersion?: number;
  notes?: string | null;
  items?: { name?: string | null; quantity?: number | null }[];
  packageEvents?: { packageId: string; events: ApiTimelineEvent[] }[];
  timeline?: ApiTimelineEvent[];
};

function asIso(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  try {
    return value.toISOString();
  } catch {
    return String(value);
  }
}

/** Format event time for detail UI (Asia/Shanghai wall clock). */
export function formatTimelineTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso || "";
  return dateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function eventsToSteps(
  events: ApiTimelineEvent[],
  delivered = false,
): ShipmentStep[] {
  if (!events.length) return [];
  // API returns newest-first; keep that for reading, mark newest as current unless delivered.
  return events.map((e, i) => {
    const when = formatTimelineTime(asIso(e.occurredAt));
    const title = (e.summary || e.rawText || e.eventType || "物流事件").trim();
    const state =
      delivered && i === 0
        ? ("done" as const)
        : i === 0
          ? ("current" as const)
          : ("done" as const);
    return {
      title,
      detail: when || undefined,
      state,
    };
  });
}

/** Merge server order package timeline into a board shipment for the detail page. */
export function enrichShipmentWithOrderDetail(
  shipment: Shipment,
  detail: ApiOrderDetail | null | undefined,
): Shipment {
  if (!detail) return shipment;

  const expectedItemUnits = detail.items?.length
    ? detail.items.reduce(
        (n, it) => n + Math.max(0, Number(it.quantity) || 0),
        0,
      )
    : shipment.expectedItemUnits;

  const orderStatus = detail.status || shipment.orderStatus || shipment.status;
  const coverageGate =
    orderStatus === "部分签收" || orderStatus === "待核实";
  const nextStatus = coverageGate
    ? orderStatus
    : shipment.status;

  const detailNotes =
    detail.notes != null ? String(detail.notes) : shipment.note;
  const itemNames = (detail.items || [])
    .map((it) => String(it.name || "").trim())
    .filter(Boolean);
  const resolved = resolveTicketTitle({
    itemName: itemNames[0] || shipment.item || null,
    notes: detailNotes,
    platform: shipment.platform,
    orderNo: shipment.orderId,
  });
  const products = itemNames.length
    ? itemNames
    : resolved.product
      ? [resolved.product]
      : shipment.products || [];

  const base: Shipment = {
    ...shipment,
    orderStatus,
    status: nextStatus,
    note: detailNotes,
    item: resolved.product || products[0] || shipment.item || "",
    products,
    fulfillmentConfirmedAt:
      asIso(detail.fulfillmentConfirmedAt) ||
      shipment.fulfillmentConfirmedAt ||
      null,
    fulfillmentConfirmedBy:
      detail.fulfillmentConfirmedBy ?? shipment.fulfillmentConfirmedBy ?? null,
    expectedItemUnits: expectedItemUnits ?? null,
    fieldLocks:
      (detail.fieldLocks as Shipment["fieldLocks"]) ||
      shipment.fieldLocks ||
      null,
    rowVersion: detail.rowVersion ?? shipment.rowVersion ?? 1,
  };

  if (!shipment.serverPackageId) return base;
  const block = (detail.packageEvents || []).find(
    (b) => b.packageId === shipment.serverPackageId,
  );
  const pkgEvents = block?.events || [];
  const orderEvents = detail.timeline || [];
  const steps = eventsToSteps(
    pkgEvents.length ? pkgEvents : orderEvents,
    nextStatus === "已签收" || shipment.filterTag === "done",
  );
  if (!steps.length) return base;
  return {
    ...base,
    steps,
    stepsNote: undefined,
    // 比现在晚 1 小时以上的（承运商时区写错了）不算最新
    eventAt: asIso(pkgEvents.find((e) => !(Date.parse(asIso(e.occurredAt)) > Date.now() + FUTURE_GRACE_MS))?.occurredAt) || shipment.eventAt,
    latest: steps[0]?.title || shipment.latest,
  };
}
