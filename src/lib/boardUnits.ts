import type { Shipment } from "../types.ts";

/** List unit contract: package cards vs distinct server orders (plan §3.2). */
export function countBoardUnits(shipments: Shipment[]): {
  packageCards: number;
  orderCount: number;
} {
  const orderIds = new Set<string>();
  for (const s of shipments) {
    if (s.serverOrderId) orderIds.add(s.serverOrderId);
    else orderIds.add(`card:${s.pageId || s.id}`);
  }
  return {
    packageCards: shipments.length,
    orderCount: orderIds.size,
  };
}

export function formatBoardUnitHint(units: {
  packageCards: number;
  orderCount: number;
}): string {
  if (units.packageCards === units.orderCount) {
    return `${units.packageCards} 票`;
  }
  return `${units.packageCards} 运单卡 · ${units.orderCount} 单`;
}
