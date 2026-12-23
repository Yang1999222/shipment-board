import { nameLabels, platformKey } from "../../shared/domain/names.ts";
import type { Shipment } from "../types.ts";

/** One shared collator: localeCompare(x, "zh") builds a new one per call (v2.2.1). */
const ZH = new Intl.Collator("zh");

export const PLATFORM_ALL = "";

/** Distinct platforms for board chips, A–Z / 中文序. */
export function listPlatforms(shipments: Shipment[]): string[] {
  const labelOf = nameLabels("platform", shipments.map((s) => s.platform));
  return [...new Set(shipments.map((s) => labelOf(s.platform)).filter(Boolean))].sort(ZH.compare);
}

export function filterByPlatform(
  shipments: Shipment[],
  platform: string,
): Shipment[] {
  const key = platformKey(platform);
  if (!key) return shipments;
  return shipments.filter((s) => platformKey(s.platform) === key);
}
