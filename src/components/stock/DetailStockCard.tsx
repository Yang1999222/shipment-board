/** 运单详情里的库存：这一单的每件货到哪了、成本多少，直接上架或记卖出。 */
import { useQuery } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import type { StockQuery } from "../../../shared/contracts/stock.ts";
import { fetchStock, stockKey } from "../../lib/stockApi.ts";
import type { Notify } from "../Toast.tsx";
import { Cost, paidText, StatusChip } from "./parts.tsx";
import { RefundBox } from "./RefundBox.tsx";
import { useTrade } from "./useTrade.tsx";

export function DetailStockCard({ orderId, onNotify, onOrdersChanged }: { orderId: string; onNotify?: Notify; onOrdersChanged?: () => void | Promise<void> }) {
  const query: StockQuery = { order: orderId, status: "all", size: 200 };
  const q = useQuery({ queryKey: stockKey(query), queryFn: () => fetchStock(query), staleTime: 30_000 });
  const trade = useTrade({ notify: (...said) => onNotify?.(...said), onOrdersChanged: () => void onOrdersChanged?.() });
  const units = q.data?.units ?? [];
  if (!units.length && !q.error) return null;
  const free = units.filter((u) => u.saleState !== "sold" && u.saleState !== "written_off" && !u.surplus);
  return (
    <section className="detail-stitch-legs" aria-labelledby="detail-stock-h">
      <header className="detail-stitch-panel-head">
        <h3 id="detail-stock-h">库存和成本</h3>
        {units.length > 1 ? <span className="field-hint">这一单 {units.length} 件</span> : null}
      </header>
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
      <ul className="detail-stock">
        {units.map((u) => (
          <li key={u.id}>
            <button type="button" className="detail-stock-name" title="看这件的成本和记录" onClick={() => trade.open({ kind: "unit", id: u.id })}>
              {u.name}{u.of > 1 ? <small>第 {u.seq} / {u.of} 件</small> : null}
            </button>
            <StatusChip unit={u} />
            <span className="detail-stock-cost"><Cost u={u} />{paidText(u) ? <small>买入 {paidText(u)}</small> : null}</span>
          </li>
        ))}
      </ul>
      {free.length ? (
        <div className="trade-inline">
          <button type="button" className="btn-secondary btn-sm" onClick={() => trade.open({ kind: "list", units: free })}>{free.some((u) => u.saleState === "listed") ? "上架 / 改价" : "上架"}</button>
          <button type="button" className="btn-primary btn-sm" onClick={() => trade.open({ kind: "sell", units: [free[0]!] })}>记卖出</button>
          {free.some((u) => u.cost?.total == null) ? <button type="button" className="btn-ghost btn-sm" onClick={() => trade.open({ kind: "cost", units: free })}>补填金额</button> : null}
        </div>
      ) : null}
      <RefundBox orderId={orderId} units={units} trade={trade} />
      {/* 挂在 .app-main 里，不挂 body：挂 body 会盖住侧栏 */}
      {trade.panel ? createPortal(trade.panel, document.querySelector(".app-main") ?? document.body) : null}
    </section>
  );
}
