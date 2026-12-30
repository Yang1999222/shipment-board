import type { Shipment } from "../types.ts";

/**
 * Is this 运单卡 finished?
 *
 * A ledger row is one package, but `status` / `filterTag` describe the whole
 * order. In an order with several packages, a delivered package sits in a
 * 部分签收 (active) order, so the package stage has to be checked too.
 * Without it the row kept its 「已签收」 button after being completed, and a
 * delivered package could be flagged as 久未更新.
 */
export function isShipmentDone(
  s: Pick<Shipment, "filterTag" | "status" | "packageStage">,
): boolean {
  if (s.filterTag === "done") return true;
  if (s.status === "已签收" || s.status === "已取消") return true;
  return s.packageStage === "delivered" || s.packageStage === "cancelled";
}
