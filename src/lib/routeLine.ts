import type { Shipment } from "../types.ts";

/**
 * Product subline for ledger / track-watch Stitch columns.
 * Prefer platform · carrier; remark as soft fallback.
 */
export function routeLine(s: Pick<Shipment, "platform" | "carrier" | "carrierName" | "remark">): string {
  const bits = [s.platform, (s.carrierName ?? s.carrier?.split(" · ")[0])?.trim()]
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i);
  if (bits.length) return bits.join(" · ");
  return s.remark ? `备注：${s.remark}` : "路线待补全";
}
