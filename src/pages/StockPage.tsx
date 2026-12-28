import { BrandPicker } from "../components/BrandPicker.tsx";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import type { StockQuery, StockUnitView } from "../../shared/contracts/stock.ts";
import { STOCK_STATUS_LABEL, TODO_LABEL, type StockStatus } from "../../shared/domain/stock.ts";
import { CategoryStarter } from "../components/CategoryStarter.tsx";
import { CapitalBar } from "../components/stock/CapitalBar.tsx";
import { MailCheckNotice } from "../components/stock/MailCheck.tsx";
import { yuan } from "../components/stock/parts.tsx";
import type { DeleteShipmentsDialog } from "../components/DeleteShipmentsDialog.tsx";
import { StockTable } from "../components/stock/StockTable.tsx";
import { useTrade } from "../components/stock/useTrade.tsx";
import { PaginationBar } from "../components/PaginationBar.tsx";
import { CHANNELS_KEY, checkUnits, fetchChannels, fetchStock, receivePackages, stockKey, takeStockPreset, unlistUnits } from "../lib/stockApi.ts";
import type { Notify } from "../components/Toast.tsx";
import { stageChipFor } from "../lib/forwardingApi.ts";
import type { OrderActions } from "../app/useOrderActions.ts";
import type { Shipment } from "../types.ts";

const TABS: (StockStatus | "instock" | "all")[] = ["instock", "transit", "warehouse", "inhand", "listed", "sold", "written_off", "all"];
const TAB_LABEL = { ...STOCK_STATUS_LABEL, instock: "在库", all: "全部" };
const SIZE = 50;

/** 库存总表（R2.1–R2.4、R3.3）：每件货一行，勾选后批量上架、卖出、到手。 */
export function StockPage({ apiOnline, notify, onOrdersChanged, onOpenShipment, onOpenUncategorized, shipments, onDelete, DeleteDialog, full = true }: {
  apiOnline: boolean;
  notify: Notify;
  onOrdersChanged?: () => void;
  onOpenShipment?: (orderId: string, packageId?: string) => void;
  /** 打开清单并筛出未分类的 */
  onOpenUncategorized?: () => void;
  /** 删除（v3.13.0）：点一件货的「删除」，删的是它那一单，进「最近删除」 */
  shipments?: Shipment[];
  onDelete?: OrderActions["deleteShipments"];
  /** 删除框由 OwnerStockPage 给：这一页帮手也用，不能直接带着它 */
  DeleteDialog?: typeof DeleteShipmentsDialog;
  /** 帮手 = false：没有出库、补成本 */
  full?: boolean;
}) {
  const [query, setQuery] = useState<StockQuery>(() => ({ status: "instock", ...takeStockPreset() }));
  const [text, setText] = useState(query.q ?? "");
  const q = useDeferredValue(text.trim());
  const [picked, setPicked] = useState<ReadonlyMap<string, StockUnitView>>(new Map());
  const trade = useTrade({ notify, onOrdersChanged, onOpenShipment, full, onSelectionDone: () => setPicked(new Map()) });
  /** 正在做哪一个批量动作：做完之前三个按钮都点不了，免得慢的时候连点两次 */
  const [working, setWorking] = useState("");
  const bulk = async (key: string, run: () => Promise<unknown>, done: string) => {
    setWorking(key);
    if (await trade.act(run, done)) setPicked(new Map());
    setWorking("");
  };
  /** 正要删哪一件的单；rows 是这一单在清单里的几行 */
  const [del, setDel] = useState<{ unit: StockUnitView; rows: Shipment[] } | null>(null);
  const askDelete = (unit: StockUnitView) => {
    const rows = (shipments ?? []).filter((s) => s.serverOrderId === unit.orderId);
    if (rows.length) setDel({ unit, rows });
    else notify("没找到这一单，刷新一下再删", "error");
  };
  const runDelete = async (withBill: boolean) => {
    if (!del || !onDelete) return;
    setWorking("delete");
    const ok = await onDelete(del.rows, { withBill, stageLabel: (x) => stageChipFor(x, Date.now()).text.split(" · ")[0]! });
    setWorking("");
    if (!ok) return;
    setPicked((old) => new Map([...old].filter(([, u]) => u.orderId !== del.unit.orderId)));
    setDel(null);
  };
  const ask: StockQuery = { ...query, q, size: SIZE };
  const list = useQuery({ queryKey: stockKey(ask), queryFn: () => fetchStock(ask), placeholderData: keepPreviousData, enabled: apiOnline });
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: fetchChannels, staleTime: 60_000, enabled: apiOnline });
  const set = (patch: StockQuery) => setQuery((old) => ({ ...old, page: 1, ...patch }));
  const d = list.data;
  const units = d?.units ?? [];
  const chosen = [...picked.values()];
  const toggle = (u: StockUnitView[]) => {
    const next = new Map(picked);
    const allIn = u.every((x) => next.has(x.id));
    for (const x of u) if (allIn) next.delete(x.id);
    else next.set(x.id, x);
    setPicked(next);
  };
  const more = [query.site, query.brand, query.category, query.channel, query.route, query.uncosted, query.hideOld].filter(Boolean).length;
  const sellable = chosen.every((u) => u.saleState !== "sold" && u.saleState !== "written_off" && !u.surplus);
  const moving = [...new Set(chosen.filter((u) => u.place === "transit" && u.packageId).map((u) => u.packageId!))];

  if (!apiOnline) return <p className="form-msg form-msg-error">服务端离线，库存要连上服务端才能看。</p>;
  return (
    <section className="trade-page" aria-label="库存总表">
      <header className="fwd-head">
        <div>
          <h1>库存总表</h1>
          <p>每件货一行，从下单一直到卖出。</p>
        </div>
      </header>

      {d?.capital ? (
        <div className="trade-panel">
          <div className="trade-panel-head"><span>占用资金</span><strong>{yuan(d.capital.total)}</strong>
            {d.uncosted ? <button type="button" className="od-link" onClick={() => trade.open({ kind: "prices" })}>另有 {d.uncosted} 件没填成本，没算进去，去补价格</button> : null}
          </div>
          <CapitalBar capital={d.capital} onPick={(place) => set({ status: place })} />
        </div>
      ) : null}

      {full && onOpenUncategorized ? <CategoryStarter enabled={apiOnline} onChanged={onOrdersChanged} onOpenUncategorized={onOpenUncategorized} /> : null}
      <MailCheckNotice enabled={trade.full} onOpen={() => trade.open({ kind: "mail" })} />

      <div className="wh-filters trade-filters">
        <div className="wh-seg trade-tabs" role="group" aria-label="库存状态">
          {TABS.map((t) => <button key={t} type="button" aria-pressed={query.status === t} onClick={() => set({ status: t, todo: undefined })}>{TAB_LABEL[t]}{d ? <small>{d.counts[t]}</small> : null}</button>)}
        </div>
        <input type="search" className="trade-search" aria-label="搜库存" placeholder="商品名、订单号、单号、编码" value={text} onChange={(e) => { setText(e.target.value); set({}); }} />
      </div>
      {query.todo ? <p className="trade-preset">只看「{TODO_LABEL[query.todo]}」<button type="button" className="od-link" onClick={() => set({ todo: undefined })}>看全部</button></p> : null}

      <details className="ledger-more-filters" open={more > 0 || undefined}>
        <summary>更多筛选{more ? <span className="ledger-filter-on">已选 {more} 项</span> : null}</summary>
        <div className="trade-selects">
          <Select label="站点" value={query.site} onChange={(site) => set({ site })} options={(d?.facets.sites ?? []).map((s) => [s, s])} />
          <Select label="品牌" value={query.brand} onChange={(brand) => set({ brand })} options={[...(d?.facets.brands ?? []).map((b): [string, string] => [b.id, b.name]), ["none", "没认出来"]]} />
          <Select label="分类" value={query.category} onChange={(category) => set({ category, brand: undefined })} options={[...(d?.facets.categories ?? []).map((c): [string, string] => [c.id, c.name]), ["none", "没分类"]]} />
          <Select label="渠道" value={query.channel} onChange={(channel) => set({ channel })} options={(channels.data ?? []).map((c) => [c.id, c.name])} />
          <Select label="路线" value={query.route} onChange={(route) => set({ route: route as StockQuery["route"] })} options={[["direct", "直邮"], ["forwarding", "转运"]]} />
          <label className="field"><span>排序</span>
            <select value={query.sort ?? "new"} onChange={(e) => set({ sort: e.target.value as StockQuery["sort"] })}>
              <option value="new">最近下单在前</option><option value="old">最早下单在前</option><option value="listed">上架最久在前</option>{full ? <option value="cost">成本最高在前</option> : null}
            </select>
          </label>
          {full ? <label className="trade-check"><input type="checkbox" className="ledger-check" checked={Boolean(query.uncosted)} onChange={(e) => set({ uncosted: e.target.checked || undefined })} /><span>只看没填成本的</span></label> : null}
          <label className="trade-check"><input type="checkbox" className="ledger-check" checked={Boolean(query.hideOld)} onChange={(e) => set({ hideOld: e.target.checked || undefined })} /><span>不看旧货</span></label>
          {more ? <button type="button" className="od-link" onClick={() => setQuery({ status: query.status })}>清掉筛选</button> : null}
        </div>
      </details>

      {chosen.length ? (
        <div className="trade-bulk" role="group" aria-label="对选中的件">
          <strong>已选 {chosen.length} 件</strong>
          <button type="button" className="btn-primary btn-sm" disabled={!sellable} onClick={() => trade.open({ kind: "list", units: chosen })}>上架</button>
          <button type="button" className="btn-secondary btn-sm" disabled={!sellable} onClick={() => trade.open({ kind: "sell", units: chosen })}>{chosen.length > 1 ? "组合卖出（一个总价）" : "卖出"}</button>
          {chosen.length > 1 ? <button type="button" className="btn-secondary btn-sm" disabled={!sellable} onClick={() => trade.open({ kind: "batchsell", unitIds: chosen.map((u) => u.id) })}>分别卖出（各填各的价）</button> : null}
          {moving.length ? <button type="button" className="btn-secondary btn-sm" disabled={Boolean(working)} onClick={() => void bulk("receive", () => receivePackages(moving), `${moving.length} 个包裹已记成到手`)}>{working === "receive" ? "保存中…" : "已到手"}</button> : null}
          {chosen.some((u) => u.needsCheck) ? <button type="button" className="btn-secondary btn-sm" disabled={Boolean(working)} onClick={() => void bulk("check", () => checkUnits(chosen.filter((u) => u.needsCheck).map((u) => u.id), "done"), "验好了")}>{working === "check" ? "保存中…" : "验好了"}</button> : null}
          {chosen.some((u) => u.saleState === "listed") && sellable ? <button type="button" className="btn-ghost btn-sm" disabled={Boolean(working)} onClick={() => void bulk("unlist", () => unlistUnits(chosen.map((u) => u.id)), "已下架")}>{working === "unlist" ? "保存中…" : "下架"}</button> : null}
          {full && sellable ? <button type="button" className="btn-ghost btn-sm" onClick={() => trade.open({ kind: "writeoff", units: chosen })}>手动出库</button> : null}
          {full ? <BrandPicker unitIds={chosen.map((u) => u.id)} brand={null} label="改品牌" onSaved={(m) => { setPicked(new Map()); trade.changed(m); }} /> : null}
          {full && chosen.some((u) => u.cost?.total == null) ? <button type="button" className="btn-ghost btn-sm" onClick={() => trade.open({ kind: "cost", units: chosen })}>补填金额</button> : null}
          <button type="button" className="od-link" onClick={() => setPicked(new Map())}>取消选择</button>
        </div>
      ) : null}

      {list.error ? <p className="form-msg form-msg-error">{(list.error as Error).message}</p> : null}
      {!d && list.isLoading ? <p className="field-hint">正在整理库存…</p> : null}
      {d && !units.length ? <p className="trade-empty">{d.counts.all ? "这个筛选下没有货。" : "还没有库存。订单里有商品时，这里会自动出现。"}</p> : null}
      {units.length ? (
        <>
          <StockTable
            units={units}
            caption="库存总表"
            selected={new Set(picked.keys())}
            onToggle={(id) => toggle(units.filter((u) => u.id === id))}
            onToggleAll={() => toggle(units)}
            onOpen={(u) => trade.open({ kind: "unit", id: u.id })}
            onStep={(step, u) => (step === "ship" ? trade.openSale(u.sale!.id, "ship") : trade.open({ kind: step, units: [u] }))}
            onDelete={full && onDelete && DeleteDialog ? askDelete : undefined}
          />
          <PaginationBar page={d!.page} totalPages={Math.max(1, Math.ceil(d!.total / d!.size))} totalItems={d!.total} pageSize={d!.size} label="库存总表" unit="件货" onChange={(page) => setQuery((old) => ({ ...old, page }))} />
        </>
      ) : null}
      {trade.panel}
      {del && DeleteDialog ? (
        <DeleteDialog
          key={del.unit.id}
          shipments={del.rows}
          busy={working === "delete"}
          onCancel={() => setDel(null)}
          onConfirm={({ withBill }) => void runDelete(withBill)}
          onOnlyOne={() => {
            setDel(null);
            trade.open({ kind: "writeoff", units: [del.unit] });
          }}
        />
      ) : null}
    </section>
  );
}

function Select({ label, value, options, onChange }: { label: string; value?: string; options: [string, string][]; onChange: (v: string | undefined) => void }) {
  return (
    <label className="field"><span>{label}</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">全部</option>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
}
