/**
 * T09: consolidation / split (合箱 / 拆箱) — upstream packages must not
 * double-count against final delivery; coverage follows the outbound path.
 */

export type ConsolidationEdge = {
  consolidationId: string;
  packageId: string;
  role: "inbound" | "outbound" | string;
};

export type FinalDeliveryPackage<T extends { id: string }> = T & {
  /** How many fulfillment slots this package represents (outbound may cover many inbounds). */
  fulfillmentSlots?: number;
};

/**
 * Packages that still count for order-level final delivery / coverage slots.
 * - 合箱 (N inbound → 1 outbound): omit inbounds; outbound weight = N
 * - 拆箱 (1 inbound → M outbound): omit inbound; each outbound weight = 1
 */
export function selectPackagesForFinalDelivery<T extends { id: string }>(
  packages: T[],
  edges: ConsolidationEdge[],
): FinalDeliveryPackage<T>[] {
  if (!packages.length) return packages;

  if (!edges.length) {
    return packages.map((p) => ({ ...p, fulfillmentSlots: 1 }));
  }

  const byConsol = new Map<
    string,
    { inbounds: Set<string>; outbounds: Set<string> }
  >();
  for (const e of edges) {
    let bucket = byConsol.get(e.consolidationId);
    if (!bucket) {
      bucket = { inbounds: new Set(), outbounds: new Set() };
      byConsol.set(e.consolidationId, bucket);
    }
    if (e.role === "outbound") bucket.outbounds.add(e.packageId);
    else if (e.role === "inbound") bucket.inbounds.add(e.packageId);
  }

  const omit = new Set<string>();
  const outboundSlots = new Map<string, number>();
  for (const bucket of byConsol.values()) {
    if (bucket.outbounds.size === 0) continue;
    for (const id of bucket.inbounds) omit.add(id);
    const outIds = [...bucket.outbounds];
    if (outIds.length === 1) {
      const only = outIds[0]!;
      const weight = Math.max(1, bucket.inbounds.size);
      outboundSlots.set(only, (outboundSlots.get(only) || 0) + weight);
    } else {
      for (const outId of outIds) {
        outboundSlots.set(outId, (outboundSlots.get(outId) || 0) + 1);
      }
    }
  }

  return packages
    .filter((p) => !omit.has(p.id))
    .map((p) => ({
      ...p,
      fulfillmentSlots: outboundSlots.get(p.id) || 1,
    }));
}
