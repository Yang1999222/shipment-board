import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState, type ReactNode } from "react";
import type { GroupProfit, MonthProfit, SaleView } from "../../shared/contracts/stock.ts";
import { SALE_STATUS_LABEL } from "../../shared/domain/costing.ts";
import { PaginationBar } from "../components/PaginationBar.tsx";
import { Profit, SaleChip, Thumb, useNarrow, yuan } from "../components/stock/parts.tsx";
import { useTrade } from "../components/stock/useTrade.tsx";
import { CHANNELS_KEY, fetchChannels, fetchSales, fetchSummary, salesKey, summaryKey, takeSalesPreset, type SalesQuery } from "../lib/stockApi.ts";
import type { Notify } from "../components/Toast.tsx";

const TABS = ["all", "toship", "expected", "realized", "returned", "cancelled"] as const;
const TAB_LABEL = { ...SALE_STATUS_LABEL, all: "全部", toship: "待发货", expected: "还没实现" };
const SIZE = 50;

/** 卖出：每笔一行，记发货、改、退货；上面是按月、渠道、品牌的利润。 */
export function SalesPage({ apiOnline, notify, onOpenShipment, onOrdersChanged, importButton, full = true }: {
  apiOnline: boolean;
  notify: Notify;
  onOpenShipment?: (orderId: string, packageId?: string) => void;
  onOrdersChanged?: () => void;
  /** 「导入平台表格」的按钮和弹窗 */
  importButton?: ReactNode;
  full?: boolean;
}) {
  const [query, setQuery] = useState<SalesQuery>(() => ({ status: "all", ...takeSalesPreset() }));
  const [text, setText] = useState("");
  const q = useDeferredValue(text.trim());
  const [year, setYear] = useState<number>();
  const [picked, setPicked] = useState<ReadonlyMap<string, SaleView>>(new Map());
  const trade = useTrade({ notify, onOpenShipment, onOrdersChanged, full, onSelectionDone: () => setPicked(new Map()) });
  const ask = { ...query, q, size: SIZE };
  const list = useQuery({ queryKey: salesKey(ask), queryFn: () => fetchSales(ask), placeholderData: keepPreviousData, enabled: apiOnline });
  const summary = useQuery({ queryKey: summaryKey(year), queryFn: () => fetchSummary(year), placeholderData: keepPreviousData, enabled: apiOnline && full });
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: fetchChannels, staleTime: 60_000, enabled: apiOnline });
  const set = (patch: SalesQuery) => setQuery((old) => ({ ...old, page: 1, ...patch }));
  const d = list.data;
  const toShip = (s: SaleView) => s.status === "expected" && !s.shippedDay;
  const toggle = (s: SaleView) => {
    const next = new Map(picked);
    if (!next.delete(s.id)) next.set(s.id, s);
    setPicked(next);
  };

  if (!apiOnline) return <p className="form-msg form-msg-error">服务端离线，卖出记录要连上服务端才能看。</p>;
  return (
    <section className="trade-page" aria-label="卖出">
      <header className="fwd-head">
        <div>
          <h1>卖出</h1>
          <p>{trade.full ? "成交先记预计利润，交易成功后算已实现。" : "卖出了在这里记一笔，发货后记上运费。"}</p>
        </div>
        <div className="fwd-head-actions">
          {importButton}
          <button type="button" className="btn-primary" onClick={() => trade.open({ kind: "sell", units: [] })}>＋ 记一笔卖出</button>
        </div>
      </header>

      {summary.data?.months ? <Summary months={summary.data.months} channel={summary.data.byChannel ?? []} brand={summary.data.byBrand ?? []} year={summary.data.year} years={summary.data.years} onYear={setYear} onMonth={(month) => set({ month: query.month === month ? undefined : month, status: "all" })} month={query.month} /> : null}

      <div className="wh-filters trade-filters">
        <div className="wh-seg trade-tabs" role="group" aria-label="卖出状态">
          {TABS.map((t) => <button key={t} type="button" aria-pressed={query.status === t} onClick={() => set({ status: t })}>{TAB_LABEL[t]}{d ? <small>{d.counts[t]}</small> : null}</button>)}
        </div>
        <select className="trade-search" aria-label="渠道" value={query.channel ?? ""} onChange={(e) => set({ channel: e.target.value || undefined })}>
          <option value="">全部渠道</option>
          {(channels.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input type="search" className="trade-search" aria-label="搜卖出" placeholder="商品名、平台订单号、编码" value={text} onChange={(e) => { setText(e.target.value); set({}); }} />
      </div>
      {query.month ? <p className="trade-preset">只看 {query.month}<button type="button" className="od-link" onClick={() => set({ month: undefined })}>看全部</button></p> : null}

      {picked.size ? (
        <div className="trade-bulk" role="group" aria-label="对选中的卖出">
          <strong>已选 {picked.size} 笔</strong>
          <button type="button" className="btn-primary btn-sm" onClick={() => trade.open({ kind: "ship", sales: [...picked.values()] })}>一起记发货</button>
          <button type="button" className="od-link" onClick={() => setPicked(new Map())}>取消选择</button>
        </div>
      ) : null}
      {list.error ? <p className="form-msg form-msg-error">{(list.error as Error).message}</p> : null}
      {!d && list.isLoading ? <p className="field-hint">读取中…</p> : null}
      {d && !d.sales.length ? <p className="trade-empty">{d.counts.all ? "这个筛选下没有卖出。" : "还没有卖出记录。卖掉一件就点「记一笔卖出」，或导入平台的订单表格。"}</p> : null}
      {d?.sales.length ? (
        <>
          <SalesTable sales={d.sales} picked={picked} canPick={toShip} onToggle={toggle} onOpen={(sale) => trade.open({ kind: "sale", sale })} onShip={(sale) => trade.open({ kind: "ship", sales: [sale] })} />
          <PaginationBar page={d.page} totalPages={Math.max(1, Math.ceil(d.total / d.size))} totalItems={d.total} pageSize={d.size} label="卖出" unit="笔卖出" onChange={(page) => setQuery((old) => ({ ...old, page }))} />
        </>
      ) : null}
      {trade.panel}
    </section>
  );
}

function SalesTable({ sales, picked, canPick, onToggle, onOpen, onShip }: { sales: SaleView[]; picked: ReadonlyMap<string, SaleView>; canPick: (s: SaleView) => boolean; onToggle: (s: SaleView) => void; onOpen: (s: SaleView) => void; onShip: (s: SaleView) => void }) {
  const narrow = useNarrow();
  const money = sales.some((s) => s.profit !== undefined);
  const title = (s: SaleView) => (s.units[0]?.name ?? "（件已不在库存里）") + (s.units.length > 1 ? ` 等 ${s.units.length} 件` : "");
  const box = (s: SaleView) => (canPick(s) ? <input type="checkbox" className="ledger-check" aria-label={`选中 ${title(s)}`} checked={picked.has(s.id)} onChange={() => onToggle(s)} /> : null);
  if (narrow) {
    return (
      <ul className="trade-cards" aria-label="卖出">
        {sales.map((s) => (
          <li key={s.id}>
            {canPick(s) ? <label className="pick-hit">{box(s)}</label> : null}
            <button type="button" className="trade-item" onClick={() => onOpen(s)}>
              <Thumb src={s.units[0]?.thumb ?? null} name={title(s)} />
              <span>
                <strong>{title(s)}</strong>
                <small>{[s.channel?.name, s.soldDay].filter(Boolean).join(" · ")}</small>
                <span className="trade-chips"><SaleChip status={s.status} shipped={Boolean(s.shippedDay)} /></span>
                <span className="trade-card-line"><span>成交 {yuan(s.price)}</span>{s.profit !== undefined ? <span>利润 <Profit value={s.profit} /></span> : null}</span>
              </span>
            </button>
            {canPick(s) ? <button type="button" className="btn-secondary btn-sm" onClick={() => onShip(s)}>记发货</button> : null}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="ledger-table-wrap" tabIndex={0} role="region" aria-label="卖出">
      <table className="ledger-table trade-table">
        <caption className="visually-hidden">卖出</caption>
        <thead><tr><th className="ledger-col-check"><span className="visually-hidden">选择</span></th><th className="ledger-col-name" data-after-check="true">商品</th><th>状态</th><th>渠道</th><th>成交日期</th><th className="trade-num">成交价</th><th className="trade-num">手续费</th><th className="trade-num">运费</th>{money ? <><th className="trade-num">成本</th><th className="trade-num">利润</th></> : null}<th>操作</th></tr></thead>
        <tbody>
          {sales.map((s) => (
            <tr key={s.id} data-selected={picked.has(s.id) || undefined} onClick={(e) => { if (!(e.target as HTMLElement).closest("button, input") && !window.getSelection()?.toString()) onOpen(s); }}>
              <td className="ledger-col-check">{box(s)}</td>
              <td className="ledger-col-name" data-after-check="true"><button type="button" className="trade-item" onClick={() => onOpen(s)}><Thumb src={s.units[0]?.thumb ?? null} name={title(s)} /><span><strong title={s.units.map((u) => u.name).join("\n")}>{title(s)}</strong><small>{[s.externalOrderNo, s.units[0]?.sku].filter(Boolean).join(" · ")}</small></span></button></td>
              <td><SaleChip status={s.status} shipped={Boolean(s.shippedDay)} /></td>
              <td>{s.channel?.name ?? "—"}</td>
              <td><time dateTime={s.soldDay}>{s.soldDay}</time></td>
              <td className="trade-num">{yuan(s.price)}</td>
              <td className="trade-num">{yuan(s.platformFee)}</td>
              <td className="trade-num">{s.shippedDay ? yuan(s.shippingFee) : "—"}</td>
              {money ? <><td className="trade-num">{s.costTotal == null ? <span className="trade-missing">未填</span> : yuan(s.costTotal)}</td><td className="trade-num"><Profit value={s.profit} /></td></> : null}
              <td className="trade-ops">{canPick(s) ? <button type="button" className="summary-action" onClick={() => onShip(s)}>记发货</button> : <button type="button" className="summary-action" onClick={() => onOpen(s)}>查看</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Summary({ months, channel, brand, year, years, month, onYear, onMonth }: { months: MonthProfit[]; channel: GroupProfit[]; brand: GroupProfit[]; year: number; years: number[]; month?: string; onYear: (y: number) => void; onMonth: (m: string) => void }) {
  const busy = months.filter((m) => m.count);
  const sum = (k: "expected" | "realized" | "revenue") => String(busy.reduce((a, m) => a + Number(m[k]), 0));
  const unknown = busy.reduce((a, m) => a + m.unknown, 0);
  const group = (title: string, rows: GroupProfit[]) => (
    <div>
      <h3>{title}</h3>
      {rows.length ? (
        <ul className="trade-lines">{rows.slice(0, 6).map((r) => <li key={r.key}><span><strong>{r.name}</strong><small>{r.count} 件次{r.combined ? " · 含组合卖出" : ""} · 卖价 {yuan(r.revenue)}</small></span><Profit value={r.profit} /></li>)}</ul>
      ) : <p className="od-muted">还没有数据。</p>}
    </div>
  );
  return (
    <div className="trade-panel">
      <div className="trade-panel-head">
        <select aria-label="年份" value={year} onChange={(e) => onYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{y} 年</option>)}</select>
        <span>已实现利润</span><strong>{yuan(sum("realized"))}</strong><span>预计还有 {yuan(sum("expected"))}</span>
        {unknown ? <small>另有 {unknown} 笔没填成本，没算进来</small> : null}
      </div>
      {busy.length ? (
        <details className="trade-more">
          <summary>按月、渠道、品牌看</summary>
          <div className="trade-summary">
            <div>
              <h3>按月（点一个月看明细）</h3>
              <ul className="trade-lines">{busy.map((m) => <li key={m.month} data-on={month === m.month || undefined}><span><button type="button" className="od-link trade-left" onClick={() => onMonth(m.month)}>{m.month}</button><small>{m.count} 笔 · 成交 {yuan(m.revenue)}{Number(m.expected) ? ` · 预计还有 ${yuan(m.expected)}` : ""}</small></span><Profit value={m.realized} /></li>)}</ul>
            </div>
            {group("按渠道", channel)}
            {group("按品牌", brand)}
          </div>
        </details>
      ) : null}
    </div>
  );
}
