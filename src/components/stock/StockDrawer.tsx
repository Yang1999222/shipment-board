import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { StockUnitView, TodoPiece } from "../../../shared/contracts/stock.ts";
import { orderDayText } from "../../../shared/domain/orderDayText.ts";
import { STOCK_STATUS_LABEL } from "../../../shared/domain/stock.ts";
import { ROUTE_LABEL } from "../../../shared/domain/packageRoute.ts";
import { checkUnits, fetchUnit, receivePackages, restoreUnits, unitKey, unlistUnits } from "../../lib/stockApi.ts";
import { stockLatest } from "../../lib/stockLight.ts";
import { useNow } from "../../lib/useNow.ts";
import { BrandPicker } from "../BrandPicker.tsx";
import { MarketPricePanel } from "../MarketPricePanel.tsx";
import type { TradeActions } from "./useTrade.tsx";
import { DateTag, Drawer, LogisticsState, Profit, StatusChip, Thumb, yuan } from "./parts.tsx";

const MOVE_LABEL: Record<string, string> = { ...STOCK_STATUS_LABEL, unlisted: "未上架", check: "需验货", checked: "验好了" };
const when = (iso: string) => new Date(iso).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
/** 卖出后成本又变了：前后值就是成本（server/services/stock/reconcile.ts 写的），帮手的数据里没有这种记录 */
const COST_MOVE = "成本变动";
const costOf = (v: string | null) => (v == null || !Number.isFinite(Number(v)) ? "未填" : yuan(v));

/** 一件货的详情：现在在哪、成本怎么来的、卖了多少、发生过什么；能做的操作都在底部。`pieces`：首页并成一行的几件，换着看。 */
export function StockDrawer({ id: first, pieces = [], trade, onClose }: { id: string; pieces?: TodoPiece[]; trade: TradeActions; onClose: () => void }) {
  const [id, setId] = useState(first);
  const q = useQuery({ queryKey: unitKey(id), queryFn: () => fetchUnit(id) });
  const [busy, setBusy] = useState(false);
  const now = useNow();
  const u = q.data?.unit;
  const act = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true);
    await trade.act(run, done);
    setBusy(false);
  };
  const which = pieces.length > 1 ? (
    <fieldset key="which" className="trade-channels">
      <legend>同一单里一样的有 {pieces.length} 件，一件一件看（下面的按钮只管选中的这件）</legend>
      <div className="wh-seg">{pieces.map((p) => <button key={p.id} type="button" aria-pressed={p.id === id} onClick={() => setId(p.id)}>第 {p.no} 件</button>)}</div>
    </fieldset>
  ) : null;
  if (!u) {
    return (
      <Drawer title="这件货" onClose={onClose}>
        {which}
        {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : <p className="od-muted">读取中…</p>}
      </Drawer>
    );
  }
  const sellable = u.saleState !== "sold" && u.saleState !== "written_off" && !u.surplus;
  return (
    <Drawer
      title={u.name}
      sub={<><span>{[u.platform, u.orderNo, orderDayText(u.orderedDay, u.dayRecorded)].filter(Boolean).join(" · ")}</span><StatusChip unit={u} /></>}
      onClose={onClose}
      busy={busy}
      foot={<UnitActions u={u} busy={busy} sellable={sellable} trade={trade} act={act} />}
    >
      {which}
      <section className="trade-hero">
        <Thumb src={u.thumb} name={u.name} />
        <dl className="trade-facts">
          <div><dt>第几件</dt><dd>{u.surplus ? `第 ${u.seq} 件` : u.of > 1 ? `第 ${u.seq} / ${u.of} 件` : "只有一件"}</dd></div>
          <div><dt>品牌</dt><dd>{trade.full ? <BrandPicker unitIds={[u.id]} brand={u.brand} onSaved={trade.changed} /> : (u.brand?.name ?? "没认出来")}</dd></div>
          <div><dt>分类</dt><dd>{u.category ? [u.category.parentName, u.category.name].filter(Boolean).join(" › ") : "没分类"}</dd></div>
          <div><dt>商家编码</dt><dd>{u.sku ? <code>{u.sku}</code> : "上架时生成"}</dd></div>
          <div><dt>挂牌价</dt><dd>{yuan(u.listPrice)}{u.listedDays != null ? `，上架 ${u.listedDays} 天` : ""}</dd></div>
          <div><dt>压货提醒</dt><dd>上架超过 {u.unsoldLimit} 天</dd></div>
        </dl>
      </section>

      {u.surplus ? <p className="form-msg form-msg-warn">订单已取消，或商品数量改少了，但这件已经上架、卖出过，或单独记过费用，所以留着没删。{u.saleState === "sold" ? "卖出记录照旧；订单其实没取消的，把订单改回来。" : "核对后可以「手动出库」，或把订单改回来。"}</p> : null}

      <section className="od-section">
        <div className="od-section-head"><h3>物流</h3><span>{ROUTE_LABEL[u.route]}{u.forwarder ? ` · ${u.forwarder}` : ""}</span></div>
        <p className="trade-latest-full"><LogisticsState unit={u} now={now} /><span>{stockLatest(u)}{u.packages.length || u.place === "inhand" ? "" : "，填了单号就能跟踪"}</span></p>
        <p className="trade-date-row">{u.dates.map((d) => <DateTag key={d.kind} date={d} label />)}</p>
        {u.packageId ? <p className="od-note">{[u.carrier, u.trackingNo].filter(Boolean).join(" ")}{trade.onOpenShipment ? <button type="button" className="od-link" onClick={() => { onClose(); trade.onOpenShipment!(u.orderId, u.packageId!); }}>打开运单详情</button> : null}</p> : null}
      </section>

      {q.data?.costLines ? (
        <section className="od-section">
          <div className="od-section-head"><h3>成本怎么算的</h3><strong>{u.cost?.total == null ? "未填" : `${u.cost.approx ? "约 " : ""}${yuan(u.cost.total)}`}</strong></div>
          <ul className="trade-lines">
            {q.data.costLines.map((l, i) => <li key={i}><span><strong>{l.label}</strong><small>{l.detail}</small></span><b>{l.cny == null ? "" : yuan(l.cny)}</b></li>)}
          </ul>
          {u.cost?.approx ? <p className="od-note">标「约」：旧货按登记的采购金额算，有笔费用那天没有汇率，或这件没写价、按同名那件的标价算。</p> : null}
          {u.cost?.total == null ? <button type="button" className="btn-secondary btn-sm trade-left" onClick={() => trade.open({ kind: "cost", units: [u] })}>补填采购金额</button> : null}
        </section>
      ) : null}

      {trade.full ? <MarketPricePanel title={u.name} sku={u.sku} /> : null}

      {q.data?.sales.length ? (
        <section className="od-section">
          <div className="od-section-head"><h3>卖出记录</h3></div>
          <ul className="trade-lines">
            {q.data.sales.map((s) => (
              <li key={s.id}>
                <span><button type="button" className="od-link" onClick={() => trade.open({ kind: "sale", sale: s })}>{s.soldDay} {s.channel?.name} {yuan(s.price)}</button><small>{s.units.length > 1 ? `${s.units.length} 件一起卖` : ""}{s.status === "returned" ? "已退货" : s.status === "cancelled" ? "已取消" : ""}</small></span>
                {s.profit !== undefined ? <Profit value={s.profit} /> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {q.data?.moves.length ? (
        <details className="trade-more">
          <summary>发生过什么（{q.data.moves.length}）</summary>
          <ul className="trade-lines">
            {q.data.moves.map((m, i) => <li key={i}><span><strong>{m.reason}</strong><small>{[when(m.at), m.actor, m.reason === COST_MOVE ? `${costOf(m.from)} → ${costOf(m.to)}` : (MOVE_LABEL[m.to] ?? ""), m.note].filter(Boolean).join(" · ")}</small></span></li>)}
          </ul>
        </details>
      ) : null}
    </Drawer>
  );
}

function UnitActions({ u, busy, sellable, trade, act }: { u: StockUnitView; busy: boolean; sellable: boolean; trade: TradeActions; act: (run: () => Promise<unknown>, done: string) => Promise<void> }) {
  const ids = [u.id];
  return (
    <>
      <details className="trade-menu">
        <summary className="btn-ghost">更多</summary>
        <div>
          {u.saleState !== "written_off" ? <button type="button" disabled={busy} onClick={() => void act(() => checkUnits(ids, u.needsCheck ? "done" : "need"), u.needsCheck ? "验好了" : "已标记需验货")}>{u.needsCheck ? "验好了" : "标记需验货"}</button> : null}
          {u.saleState === "listed" ? <button type="button" disabled={busy} onClick={() => void act(() => unlistUnits(ids), "已下架")}>下架</button> : null}
          {trade.full && (u.saleState === "unlisted" || u.saleState === "listed") ? <button type="button" disabled={busy} onClick={() => trade.open({ kind: "writeoff", units: [u] })}>手动出库</button> : null}
          {trade.full && u.saleState === "written_off" ? <button type="button" disabled={busy} onClick={() => void act(() => restoreUnits(ids), "已撤销出库")}>撤销出库</button> : null}
        </div>
      </details>
      {u.packageId && u.place === "transit" ? <button type="button" className="btn-secondary" disabled={busy} onClick={() => void act(() => receivePackages([u.packageId!]), "整个包裹已记成到手")}>已到手</button> : null}
      {sellable ? <button type="button" className="btn-secondary" disabled={busy} onClick={() => trade.open({ kind: "list", units: [u] })}>{u.saleState === "listed" ? "改价" : "上架"}</button> : null}
      {sellable ? <button type="button" className="btn-primary" disabled={busy} onClick={() => trade.open({ kind: "sell", units: [u] })}>卖出</button> : null}
      {u.sale ? <button type="button" className="btn-primary" disabled={busy} onClick={() => trade.openSale(u.sale!.id)}>看这笔卖出</button> : null}
    </>
  );
}
