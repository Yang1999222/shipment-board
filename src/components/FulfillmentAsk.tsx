import { useQuery } from "@tanstack/react-query";
import { fulfillmentAsk } from "../lib/fulfillment.ts";
import { goToCard, PARCELS_CARD } from "../lib/goToCard.ts";
import { fetchParcels, parcelsKey } from "../lib/parcelsApi.ts";

/** 运单详情顶上：这一单的包裹都到了、看板却算不到齐时，请人确认。还有包裹在路上就不出现。 */
export function FulfillmentAsk({ orderId, busy, onConfirm }: { orderId: string; busy?: boolean; onConfirm: () => void | Promise<void> }) {
  // 和「包裹和商品」卡片读同一份
  const q = useQuery({ queryKey: parcelsKey(orderId), queryFn: () => fetchParcels(orderId), staleTime: 30_000 });
  const ask = fulfillmentAsk(q.data);
  if (!ask) return null;
  return (
    <div className="fulfillment-confirm">
      <p>{ask.text}</p>
      {ask.pick ? (
        <button type="button" className="btn-primary" onClick={() => goToCard(PARCELS_CARD)}>
          去选包裹
        </button>
      ) : null}
      <button type="button" className={ask.pick ? "btn-secondary" : "btn-primary"} disabled={busy} onClick={() => void onConfirm()}>
        {busy ? "确认中…" : "确认履约已齐"}
      </button>
    </div>
  );
}
