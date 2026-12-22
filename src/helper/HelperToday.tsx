/** 帮手的第一页：今天要验哪些货、上架哪些、发哪些。没有金额。 */
import { useQuery } from "@tanstack/react-query";
import { TodoPanel } from "../components/stock/TodoPanel.tsx";
import { useTrade } from "../components/stock/useTrade.tsx";
import { fetchToday, presetSales, presetStock, TODAY_KEY } from "../lib/stockApi.ts";
import type { HelperPageProps } from "./helperPages.tsx";

const go = (page: "stock" | "sales") => {
  window.location.hash = `#/helper/${page}`;
};

export function HelperToday({ onNotify }: HelperPageProps) {
  const today = useQuery({ queryKey: TODAY_KEY, queryFn: fetchToday, refetchInterval: 300_000 });
  const trade = useTrade({ notify: onNotify, full: false });
  if (today.error) return <p className="form-msg form-msg-error">{(today.error as Error).message}</p>;
  return (
    <div className="home-today" aria-busy={!today.data || undefined}>
      <TodoPanel
        today={today.data}
        trade={trade}
        goStock={(q) => {
          presetStock(q);
          go("stock");
        }}
        goSales={(status) => {
          presetSales({ status });
          go("sales");
        }}
      />
      {trade.panel}
    </div>
  );
}
