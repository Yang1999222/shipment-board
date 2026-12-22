/** v3 P5「AI 助手 · 生意建议」：小结、什么好卖、压货怎么办、该卖多少钱。都是规则算的，不用接 AI。 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import type { StockInsights, UnsoldRowView } from "../../shared/contracts/aiStock.ts";
import { nameKey } from "../../shared/domain/stock.ts";
import { PERIOD_LABEL, periodRange, PROFIT_DIM_LABEL, type ProfitDim, type ProfitPeriod } from "../../shared/domain/stockInsights.ts";
import { fetchInsights, insightsKey } from "../lib/aiStockApi.ts";
import { todayBeijing } from "../lib/costText.ts";
import { fetchStock, stockKey } from "../lib/stockApi.ts";
import { AiSummaryCard } from "./AiSummaryCard.tsx";
import { MarketPricePanel } from "./MarketPricePanel.tsx";
import { Profit, yuan } from "./stock/parts.tsx";
import { useTrade } from "./stock/useTrade.tsx";

export function AiStockAdvice({ notify, onOpenPackage }: { notify: (text: string, tone?: "error") => void; onOpenPackage?: (packageId: string) => void }) {
  const trade = useTrade({ notify, onOpenShipment: onOpenPackage ? (_orderId, packageId) => onOpenPackage(packageId) : undefined });
  const [dim, setDim] = useState<ProfitDim>("brand");
  const [period, setPeriod] = useState<ProfitPeriod>("this_year");
  const range = periodRange(period, todayBeijing());
  const q = useQuery({ queryKey: insightsKey(dim, range.from, range.to), queryFn: () => fetchInsights(dim, range.from, range.to), placeholderData: keepPreviousData });
  return (
    <div className="aib">
      <AiSummaryCard notify={notify} onOpenUnit={(id) => trade.open({ kind: "unit", id })} onOpenShipment={onOpenPackage ? (_orderId, packageId) => onOpenPackage(packageId) : undefined} />

      <section className="trade-panel" aria-labelledby="aib-profit">
        <h2 id="aib-profit">什么好卖</h2>
        <div className="aib-filters">
          <div className="wh-seg" role="group" aria-label="按什么看">{(Object.keys(PROFIT_DIM_LABEL) as ProfitDim[]).map((d) => <button key={d} type="button" aria-pressed={dim === d} onClick={() => setDim(d)}>{PROFIT_DIM_LABEL[d]}</button>)}</div>
          <select aria-label="哪段时间卖出的" value={period} onChange={(e) => setPeriod(e.target.value as ProfitPeriod)}>{(Object.keys(PERIOD_LABEL) as ProfitPeriod[]).map((p) => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}</select>
        </div>
        {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
        {q.data ? <ProfitTable d={q.data} /> : q.isLoading ? <p className="field-hint">读取中…</p> : null}
      </section>

      <section className="trade-panel" aria-labelledby="aib-unsold">
        <h2 id="aib-unsold">压货怎么办</h2>
        {q.data ? <UnsoldList rows={q.data.unsold} onOpen={(id) => trade.open({ kind: "unit", id })} onPrice={(id) => trade.openUnit(id, "list")} /> : null}
      </section>

      <PriceLookup />
      {trade.panel}
    </div>
  );
}

export function ProfitTable({ d }: { d: StockInsights }) {
  if (!d.rows.length) return <p className="trade-empty">这段时间没有卖出记录。</p>;
  const t = d.total;
  const notes = [
    "利润含还没实现的，和卖出页一样算",
    d.rows.some((r) => r.combined) ? "「含组合」：几件一起卖的，按成本比例拆开" : "",
    t.returned ? `退货 ${t.returned} 件，不算收入，只亏手续费和运费` : "",
    t.unknown ? `另有 ${t.unknown} 件没填成本，没算进来` : "",
    d.rows.some((r) => r.few) ? "「样本少」：卖出不到 3 件，只能参考" : "",
  ].filter(Boolean);
  return (
    <>
      <div className="ledger-table-wrap ai-advice-table" tabIndex={0} role="region" aria-label="什么好卖">
        <table className="ledger-table aib-table">
          <caption className="visually-hidden">按{PROFIT_DIM_LABEL[d.dim]}看卖出利润</caption>
          <thead><tr><th scope="col">{PROFIT_DIM_LABEL[d.dim]}</th><th scope="col" className="aib-num">利润</th><th scope="col" className="aib-num">利润率</th><th scope="col" className="aib-num">收入</th><th scope="col" className="aib-num">卖出</th><th scope="col" className="aib-num">平均几天卖出</th></tr></thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.key}>
                <th scope="row" title={r.name}><span className="aib-name">{r.name}</span>{r.combined ? <span className="ai-tag">含组合</span> : null}{r.few && r.pieces ? <span className="ai-tag" data-tone="warn">样本少</span> : null}</th>
                <td className="aib-num">{r.profit == null ? <span className="trade-missing">没填成本</span> : <Profit value={r.profit} />}</td>
                <td className="aib-num">{r.margin == null ? "—" : `${r.margin}%`}</td>
                <td className="aib-num">{r.profit == null ? "—" : yuan(r.revenue)}</td>
                <td className="aib-num">{r.pieces} 件{r.unknown ? <small>另 {r.unknown} 件没成本</small> : null}</td>
                <td className="aib-num">{r.avgDays == null ? "—" : `${r.avgDays} 天`}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th scope="row">合计</th><td className="aib-num"><Profit value={t.profit} /></td><td className="aib-num">{Number(t.revenue) > 0 ? `${Math.round((Number(t.profit) / Number(t.revenue)) * 1000) / 10}%` : "—"}</td><td className="aib-num">{yuan(t.revenue)}</td><td className="aib-num">{t.pieces} 件</td><td /></tr></tfoot>
        </table>
      </div>
      <p className="field-hint">{notes.join("；")}。</p>
    </>
  );
}

export function UnsoldList({ rows, onOpen, onPrice }: { rows: UnsoldRowView[]; onOpen: (unitId: string) => void; onPrice: (unitId: string) => void }) {
  if (!rows.length) return <p className="trade-empty">没有压货。</p>;
  return (
    <ul className="trade-lines aib-unsold">
      {rows.map((u) => (
        <li key={u.unitId}>
          <span>
            <button type="button" className="od-link" onClick={() => onOpen(u.unitId)}>{u.name}{u.pieces > 1 ? ` × ${u.pieces}` : ""}</button>
            <small>{u.reasons.join("；")}</small>
          </span>
          <span className="aib-target">
            <b>{u.target == null ? "给不出价" : `${u.action === "clear" ? "清货" : "降到"} ${yuan(u.target)}`}</b>
            <small>{u.listPrice ? `挂牌 ${yuan(u.listPrice)}` : "没有挂牌价"}</small>
            <button type="button" className="btn-secondary btn-sm" onClick={() => onPrice(u.unitId)}>改价</button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 查一款货该卖多少钱：先从库存和卖过的里找，没有的也能按打的名字记市场价。 */
function PriceLookup() {
  const [text, setText] = useState("");
  const [pick, setPick] = useState<{ title: string; sku: string | null } | null>(null);
  const word = useDeferredValue(text.trim());
  const ask = { status: "all" as const, q: word, size: 50 };
  const hits = useQuery({ queryKey: stockKey(ask), queryFn: () => fetchStock(ask), enabled: word.length > 1 && !pick });
  const names = [...new Map((hits.data?.units ?? []).map((u) => [nameKey(u.name), { title: u.name, sku: u.sku }])).values()].slice(0, 8);
  return (
    <section className="trade-panel" aria-labelledby="aib-price">
      <h2 id="aib-price">该卖多少钱</h2>
      <input type="search" className="trade-search" aria-label="查哪件货" placeholder="输入商品名或商家编码" value={text} onChange={(e) => { setText(e.target.value); setPick(null); }} />
      {pick ? <><p className="field-hint">{pick.title}<button type="button" className="od-link" onClick={() => setPick(null)}>换一件</button></p><MarketPricePanel key={pick.title} title={pick.title} sku={pick.sku} /></> : word.length > 1 ? (
        <div className="aia-suggest" aria-label="找到的货">
          {names.map((n) => <button key={n.title} type="button" className="ai-chip" onClick={() => setPick(n)}>{n.title}</button>)}
          {hits.data && !names.some((n) => nameKey(n.title) === nameKey(word)) ? <button type="button" className="ai-chip" onClick={() => setPick({ title: word, sku: null })}>{names.length ? "都不是，" : "库存里没有，"}就查「{word}」</button> : null}
        </div>
      ) : null}
    </section>
  );
}
