import type { Shipment } from "../types.ts";

/** One shared collator: localeCompare(x, "zh") builds a new one per call (v2.2.1). */
const ZH = new Intl.Collator("zh");

export const PLATFORM_ALL = "";

/** Distinct platforms for board chips, A–Z / 中文序. */
export function listPlatforms(shipments: Shipment[]): string[] {
  const set = new Set<string>();
  for (const s of shipments) {
    const p = (s.platform || "").trim();
    if (p) set.add(p);
  }
  return [...set].sort(ZH.compare);
}

export function filterByPlatform(
  shipments: Shipment[],
  platform: string,
): Shipment[] {
  const p = platform.trim();
  if (!p) return shipments;
  return shipments.filter((s) => (s.platform || "").trim() === p);
}
