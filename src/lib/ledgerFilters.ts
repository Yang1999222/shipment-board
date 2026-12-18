import { homeColumnForShipment } from "./homePipeline.ts";
import type { FilterKey, Shipment } from "../types.ts";

const RECENT_VERIFY_MS = 24 * 60 * 60 * 1000;

/**
 * Stitch ledger chips (mock _6):
 * - 全部订单 → all
 * - 清关与派送 → customs + domestic columns
 * - 刚核实更新 → recently touched / 待核实 / watch
 * - 已完成 → done
 */
export function matchesLedgerFilter(
  shipment: Shipment,
  filter: FilterKey,
  nowMs = Date.now(),
): boolean {
  if (filter === "all") return true;
  if (filter === "done") {
    return shipment.filterTag === "done";
  }
  if (filter === "active") {
    // 清关与派送
    if (shipment.filterTag === "done") return false;
    const col = homeColumnForShipment(shipment);
    return col === "customs" || col === "domestic";
  }
  // 刚核实更新
  if (shipment.filterTag === "watch" || shipment.status === "待核实") return true;
  if (/核实|已采用|回传/.test(shipment.latest || "")) return true;
  const t = Date.parse(shipment.eventAt || "");
  if (Number.isFinite(t) && nowMs - t <= RECENT_VERIFY_MS) return true;
  return false;
}

export function countLedgerFilters(
  shipments: Shipment[],
  nowMs = Date.now(),
): Record<FilterKey, number> {
  const counts: Record<FilterKey, number> = {
    all: shipments.length,
    active: 0,
    watch: 0,
    done: 0,
  };
  for (const s of shipments) {
    if (matchesLedgerFilter(s, "active", nowMs)) counts.active += 1;
    if (matchesLedgerFilter(s, "watch", nowMs)) counts.watch += 1;
    if (matchesLedgerFilter(s, "done", nowMs)) counts.done += 1;
  }
  return counts;
}
