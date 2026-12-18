import { isShipmentDone } from "./shipmentDone.ts";
import { STALE_WATCH_MS } from "./staleWatch.ts";
import type { Shipment } from "../types.ts";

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

const CUSTOMS_RE = /清关|海关|口岸|查验|放行/;
const DOMESTIC_RE = /派送|揽收|营业点|网点|顺丰|中通|圆通|韵达|申通|极兔|京东快递/;
const INTL_RE = /航班|离港|中转机场|货站|安检放行|国际|JFK|浦东|仁川|特拉华/;

function blobOf(s: Shipment): string {
  return `${s.status || ""} ${s.latest || ""} ${s.item || ""}`;
}

/**
 * Map a live package card onto a home kanban column.
 * Done / cancelled packages are omitted (return null).
 */
export function homeColumnForShipment(s: Shipment): HomeColumnId | null {
  // v2.6.1: shipments are replaced, never edited in place, so the column of one
  // object never changes. 物流动态检测 asks 3× per parcel (6000 parcels at 5000
  // orders), the home board once more; each call joins text and runs 4 regexes.
  const hit = columnCache.get(s);
  if (hit !== undefined) return hit;
  const col = columnFor(s);
  columnCache.set(s, col);
  return col;
}

const columnCache = new WeakMap<Shipment, HomeColumnId | null>();

function columnFor(s: Shipment): HomeColumnId | null {
  if (isShipmentDone(s)) return null;

  const stage = s.packageStage || "";
  const status = String(s.status || "");
  const blob = blobOf(s);

  // Package stage + logistics text beat order-status defaults (create often
  // leaves status=待发货 while the parcel is already in customs / transit).
  if (stage === "customs" || CUSTOMS_RE.test(blob)) return "customs";
  if (stage === "at_warehouse" || status === "待集运") return "at_warehouse";
  if (stage === "awaiting_pickup" || status === "待取件") return "domestic";
  if (DOMESTIC_RE.test(blob) && !INTL_RE.test(blob)) return "domestic";
  if (stage === "in_transit" || INTL_RE.test(blob) || status === "运输中") {
    return "intl_transit";
  }
  if (stage === "pending_ship" || status === "待发货") return "awaiting_inbound";
  if (stage === "unknown" || !stage) {
    if (status === "待核实") return "awaiting_inbound";
    return "intl_transit";
  }
  return "intl_transit";
}

export function trackingTail(trackingNo: string | undefined | null): string {
  const raw = String(trackingNo || "").trim();
  if (!raw) return "—";
  if (raw.length <= 4) return raw;
  return raw.slice(-4);
}

export function isStaleShipment(
  s: Shipment,
  nowMs = Date.now(),
  staleAfterMs = STALE_WATCH_MS,
): boolean {
  if (isShipmentDone(s)) return false;
  if (s.status === "待集运" || s.packageStage === "at_warehouse") return false;
  const trackingNo = String(s.trackingNo || "").trim();
  if (!trackingNo) return false;
  const t = Date.parse(s.eventAt || "");
  if (!Number.isFinite(t) || !t) return false;
  return nowMs - t >= staleAfterMs;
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
