import type { Shipment } from "../types.ts";
import { isStaleShipment, shipmentPhase } from "./shipmentLight.ts";

export { isStaleShipment };

/** Kanban columns on the Stitch home board (transport stages). */
export type HomeColumnId =
  | "awaiting_inbound"
  | "at_warehouse"
  | "intl_transit"
  | "customs"
  | "domestic";

export type HomeColumn = {
  id: HomeColumnId;
  title: string;
};

export const HOME_COLUMNS: HomeColumn[] = [
  { id: "awaiting_inbound", title: "待入仓" },
  { id: "at_warehouse", title: "已入仓" },
  { id: "intl_transit", title: "国际运输" },
  { id: "customs", title: "清关中" },
  { id: "domestic", title: "国内派送" },
];

/**
 * Map a live package card onto a home kanban column.
 * Done / cancelled packages are omitted (return null).
 */
export function homeColumnForShipment(s: Shipment): HomeColumnId | null {
  const phase = shipmentPhase(s);
  if (phase === "delivered" || phase === "cancelled") return null;
  return phase === "awaiting_pickup" ? "domestic" : phase;
}

export function trackingTail(trackingNo: string | undefined | null): string {
  const raw = String(trackingNo || "").trim();
  if (!raw) return "—";
  if (raw.length <= 4) return raw;
  return raw.slice(-4);
}

export function groupShipmentsByHomeColumn(
  shipments: Shipment[],
  nowMs = Date.now(),
): Record<HomeColumnId, Shipment[]> {
  const out: Record<HomeColumnId, Shipment[]> = {
    awaiting_inbound: [],
    at_warehouse: [],
    intl_transit: [],
    customs: [],
    domestic: [],
  };
  for (const s of shipments) {
    const col = homeColumnForShipment(s);
    if (!col) continue;
    out[col].push(s);
  }
  for (const list of Object.values(out)) sortHomeColumn(list, nowMs);
  return out;
}

/**
 * Order inside a column: stalled packages first (they need a person), then the
 * most recent event first. The board shows only the top of each column, so
 * this decides what is on screen.
 */
export function sortHomeColumn(list: Shipment[], nowMs = Date.now()): Shipment[] {
  const key = list.map((s) => ({
    s,
    stale: isStaleShipment(s, nowMs) ? 0 : 1,
    at: Date.parse(s.eventAt || "") || 0,
  }));
  key.sort((a, b) => a.stale - b.stale || b.at - a.at);
  for (let i = 0; i < key.length; i++) list[i] = key[i]!.s;
  return list;
}
