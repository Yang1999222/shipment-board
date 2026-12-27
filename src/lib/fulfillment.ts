/** 「确认履约已齐」什么时候问、怎么说：看这一单全部没取消的包裹，和还没选在哪个包裹的货。 */
import { looseShares, type ParcelsView } from "../../shared/domain/parcels.ts";
import type { Shipment } from "../types.ts";

/** 单子停在「部分签收 / 待核实」、人还没确认过的才用得着问 */
export function mayAskFulfillment(s: Pick<Shipment, "source" | "serverOrderId" | "fulfillmentConfirmedAt" | "orderStatus" | "status">): boolean {
  if (s.source !== "server" || !s.serverOrderId || s.fulfillmentConfirmedAt) return false;
  const status = s.orderStatus || s.status;
  return status === "部分签收" || status === "待核实";
}

/** 要问就返回说明；还有包裹在路上、没有包裹、还没读到，都不问。`pick`：先请人去选包裹 */
export function fulfillmentAsk(view: Pick<ParcelsView, "items" | "parcels" | "waiting"> | undefined): { text: string; pick: boolean } | null {
  if (!view || view.waiting !== 0 || !view.parcels.some((p) => p.stage === "delivered")) return null;
  const loose = looseShares(view.items, view.parcels).reduce((n, s) => n + s.quantity, 0);
  if (loose) return { pick: true, text: `包裹都签收了，还有 ${loose} 件没选在哪个包裹，看板不知道到没到。选好就会算到齐；确实都到了、不想选，也可以直接确认。` };
  return { pick: false, text: "包裹都签收了，可商品件数没写全或对不上，看板不敢算到齐。确认没有别的件要来，就点一下，整单算已签收。" };
}
