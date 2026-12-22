/**
 * v3 P5 定价和市场价（需求 R5.4、R5.6）：保本价、建议价区间和依据；去平台搜一下，把看到的价格记下来。
 * 传商品名和商家编码就能用。看板自己不抓网站。含成本，只给管理员和成员。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { MarketPricePage, PriceAdviceView } from "../../shared/contracts/aiStock.ts";
import { MARKET_SOURCES, marketSearchUrl, marketSource, type MarketSource } from "../../shared/domain/marketSearch.ts";
import { addMarketPrice, deleteMarketPrice, fetchMarket, MARKET_KEY, marketKey } from "../lib/aiStockApi.ts";
import { todayBeijing } from "../lib/costText.ts";
import { TRADE_KEY } from "../lib/stockApi.ts";
import { CurrencySelect } from "./CostForm.tsx";
import { yuan } from "./stock/parts.tsx";

export function MarketPricePanel({ title, sku = null }: { title: string; sku?: string | null }) {
  const q = useQuery({ queryKey: marketKey(title, sku), queryFn: () => fetchMarket(title, sku) });
  const [adding, setAdding] = useState(false);
  const client = useQueryClient();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const remove = async (id: string, text: string) => {
    if (!window.confirm(`删掉「${text}」这条市场价？`)) return;
    setBusy(id);
    setError("");
    try {
      await deleteMarketPrice(id);
      await client.invalidateQueries({ queryKey: MARKET_KEY });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const d = q.data;
  return (
    <section className="od-section market-panel" aria-label="定价和市场价">
      <div className="od-section-head"><h3>该卖多少钱</h3>{d ? <strong>{priceText(d.advice)}</strong> : null}</div>
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
      {d ? <><UnsoldNow rows={d.unsold} /><Advice a={d.advice} /></> : q.isLoading ? <p className="field-hint">读取中…</p> : null}

      <div className="od-section-head"><h3>市场价</h3>{adding ? null : <button type="button" className="od-link" onClick={() => setAdding(true)}>＋ 记一条</button>}</div>
      <p className="market-links"><span>去搜同款：</span>{MARKET_SOURCES.map((s) => { const url = marketSearchUrl(s.id, title); return url ? <a key={s.id} href={url} target="_blank" rel="noreferrer noopener">{s.name}</a> : null; })}</p>
      {adding ? <MarketForm title={title} sku={sku} onClose={() => setAdding(false)} /> : null}
      {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      {d ? <PriceList prices={d.prices} busy={busy} onRemove={(id, text) => void remove(id, text)} /> : null}
    </section>
  );
}

const priceText = (a: PriceAdviceView) => (a.low == null ? "给不出" : a.low === a.high ? yuan(a.low) : `${yuan(a.low)} – ${yuan(a.high)}`);

/** 压着的那几条：和「压货怎么办」同一条结论。 */
export function UnsoldNow({ rows }: { rows: MarketPricePage["unsold"] }) {
  return rows.map((u) => <p key={u.unitId} className="form-msg form-msg-warn">上架 {u.listedDays} 天没卖出{u.pieces > 1 ? `（${u.pieces} 件）` : ""}，{u.conclusion}。</p>);
}

export function Advice({ a }: { a: PriceAdviceView }) {
  return (
    <>
      {a.belowBreakEven ? <p className="form-msg form-msg-warn">这个价低于保本价 {yuan(a.breakEven)}，卖了会亏。</p> : null}
      <ul className="market-reasons">
        {a.reasons.map((r) => <li key={r}>{r}</li>)}
        {a.missing.map((r) => <li key={r} data-missing="true">{r}</li>)}
      </ul>
    </>
  );
}

function PriceList({ prices, busy, onRemove }: { prices: MarketPricePage["prices"]; busy: string; onRemove: (id: string, text: string) => void }) {
  if (!prices.length) return <p className="field-hint">还没记过。看到同款的价格就记一条，定价会参考最近 90 天的。</p>;
  return (
    <ul className="trade-lines">
      {prices.map((p) => {
        const price = p.currency === "CNY" ? yuan(p.price) : `${Number(p.price).toLocaleString("zh-CN")} ${p.currency}`;
        return (
          <li key={p.id}>
            <span>
              <strong>{p.url ? <a href={p.url} target="_blank" rel="noreferrer noopener">{p.sourceName}</a> : p.sourceName}</strong>
              <small>{p.day}{p.currency === "CNY" ? "" : p.cny ? ` · 约 ${yuan(p.cny)}` : " · 那天没有汇率"}</small>
            </span>
            <span className="market-price"><b>{price}</b><button type="button" className="od-link" disabled={busy === p.id} aria-label={`删掉 ${p.day} ${p.sourceName} ${price}`} onClick={() => onRemove(p.id, `${p.sourceName} ${price}`)}>删除</button></span>
          </li>
        );
      })}
    </ul>
  );
}

function MarketForm({ title, sku, onClose }: { title: string; sku: string | null; onClose: () => void }) {
  const client = useQueryClient();
  const [source, setSource] = useState<MarketSource>("xianyu");
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const [day, setDay] = useState(() => todayBeijing());
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await addMarketPrice({ title, sku, source, price: price.trim(), currency, day, url: url.trim() || null });
      await client.invalidateQueries({ queryKey: TRADE_KEY });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <form className="trade-form market-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="trade-two">
        <label className="field"><span>在哪看到的</span><select value={source} disabled={busy} onChange={(e) => { const s = e.target.value as MarketSource; setSource(s); setCurrency(marketSource(s)!.currency); }}>{MARKET_SOURCES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field"><span>哪天</span><input type="date" value={day} max={todayBeijing()} disabled={busy} onChange={(e) => setDay(e.target.value)} /></label>
        <label className="field"><span>价格</span><input inputMode="decimal" required autoFocus value={price} disabled={busy} onChange={(e) => setPrice(e.target.value)} /></label>
        <div className="field"><span>币种</span><CurrencySelect value={currency} onChange={setCurrency} disabled={busy} /></div>
      </div>
      <label className="field"><span>网址（可不填）</span><input type="url" value={url} placeholder={`https://…${marketSource(source)!.domain}/…`} disabled={busy} onChange={(e) => setUrl(e.target.value)} /></label>
      {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      <div className="market-form-acts"><button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="btn-primary btn-sm" disabled={busy || !price.trim()}>{busy ? "保存中…" : "记下"}</button></div>
    </form>
  );
}
