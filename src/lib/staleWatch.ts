import type { Shipment } from "../types.ts";
import { STALE_AFTER_MS } from "../../shared/domain/packageLight.ts";
import { isShipmentDone } from "./shipmentDone.ts";
import { shipmentStaleHours } from "./shipmentLight.ts";

/** Active packages with no event for this long surface under「轨迹停更」(Stitch: 48h). */
export const STALE_WATCH_MS = STALE_AFTER_MS;

/**
 * Promote long-quiet in-transit / pending packages into filterTag=watch
 * so the homepage「需关注」filter catches them for daily triage.
 *
 * `eventAt` must be the latest logistics event time (occurredAt), not
 * order/package `updatedAt` or last provider poll clock.
 */
export function withStaleWatch(
  shipments: Shipment[],
  nowMs = Date.now(),
  staleMs = STALE_WATCH_MS,
): Shipment[] {
  return shipments.map((s) => {
    if (s.filterTag === "watch" || isShipmentDone(s)) return s;
    // In the warehouse, no number, no usable event time: not 停更 (shared/domain/packageLight.ts).
    const hours = shipmentStaleHours(s, nowMs, staleMs);
    if (hours == null) return s;
    const quietLabel =
      hours < 96 ? `${hours} 小时未更新` : `${Math.floor(hours / 24)} 天未更新`;
    // Same input object + same quiet bucket → same output object, so rows that
    // did not change keep their identity (and their cached search text).
    const cached = staleCache.get(s);
    if (cached && cached.hours === hours) return cached.out;
    const out: Shipment = {
      ...s,
      filterTag: "watch",
      tone: s.tone === "danger" ? s.tone : "warning",
      latest: s.latest?.includes("未更新")
        ? s.latest
        : `${s.latest || "无新动态"} · ${quietLabel}`,
    };
    staleCache.set(s, { hours, out });
    return out;
  });
}

const staleCache = new WeakMap<Shipment, { hours: number; out: Shipment }>();
