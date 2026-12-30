/** 今天要处理（R3.2）：九类，每条直接点了就能办。首页和帮手的第一页共用。 */
import { useState } from "react";
import type { BoardToday, StockQuery, TodoItem } from "../../../shared/contracts/stock.ts";
import { TODO_LABEL, type TodoKind } from "../../../shared/domain/stock.ts";
import { PARCELS_CARD } from "../../lib/goToCard.ts";
import { checkUnits, receivePackages } from "../../lib/stockApi.ts";
import type { Shipment } from "../../types.ts";
import { ReceivedButton, type Receive } from "../ReceivedButton.tsx";
import { NeedsList } from "./NeedsList.tsx";
import { Thumb } from "./parts.tsx";
import type { useTrade } from "./useTrade.tsx";

const FIRST = 5;
/** 一条说的是一个包裹，不是一件货 */
const PER_PACKAGE: readonly TodoKind[] = ["number", "stale", "arriving", "place"];
type Trade = ReturnType<typeof useTrade>;
/** `card`：打开后直接滚到哪张卡片 */
type OpenShipment = (orderId: string, packageId?: string, card?: string) => void;
/** 「轨迹停更」「今明到货」说的是包裹：和别处同一个「已签收」。没给（帮手的页面）、在看板上找不到的，还是原来的「已到手」 */
export type TodoParcels = { receive: Receive; of: (packageId: string) => Shipment | undefined };

export function TodoPanel({ today: d, trade, onOpenShipment, goStock, goSales, parcels }: {
  today: BoardToday | undefined;
  trade: Trade;
  /** 不给 = 打不开运单详情（帮手） */
  onOpenShipment?: OpenShipment;
  goStock: (q: StockQuery) => void;
  goSales: (status: string) => void;
  parcels?: TodoParcels;
}) {
  const [tab, setTab] = useState<TodoKind | null>(null);
  const [all, setAll] = useState(false);
  const kind = tab ?? d?.todos.find((t) => t.total)?.kind ?? "stale";
  const group = d?.todos.find((t) => t.kind === kind);
  /** 列出来的这些行一共几件：比总数少，就是还有没列的 */
  const listed = (group?.items ?? []).reduce((n, t) => n + (t.pieces?.length ?? 1), 0);
  return (
    <section className="trade-panel" id="home-todo" aria-labelledby="home-todo-title">
      <h2 id="home-todo-title">今天要处理</h2>
      <div className="wh-seg trade-tabs" role="group" aria-label="要处理的种类">
        {(d?.todos ?? []).map((t) => <button key={t.kind} type="button" aria-pressed={kind === t.kind} data-empty={!t.total || undefined} onClick={() => { setTab(t.kind); setAll(false); }}>{TODO_LABEL[t.kind]}<small>{t.total}</small></button>)}
      </div>
      {group && !group.total ? <p className="trade-empty">{TODO_LABEL[kind]}：没有要处理的。</p> : null}
      {kind === "needs" ? <NeedsList items={(group?.items ?? []).slice(0, all ? undefined : FIRST)} trade={trade} onOpenShipment={onOpenShipment} /> : <ul className="home-todos">
        {(group?.items ?? []).slice(0, all ? undefined : FIRST).map((t) => <TodoRow key={t.saleId ?? (PER_PACKAGE.includes(kind) ? t.packageId : t.unitId)} item={t} trade={trade} onOpenShipment={onOpenShipment} parcels={parcels} />)}
      </ul>}
      {group && group.items.length > FIRST ? (
        <p className="home-todo-more">
          {!all ? <button type="button" className="od-link" onClick={() => setAll(true)}>再看 {group.items.length - FIRST} 条</button> : null}
          {kind !== "needs" && (group.total > listed || all) ? <button type="button" className="od-link" onClick={() => (kind === "toship" ? goSales("toship") : goStock({ todo: kind, status: "all" }))}>去批量处理（共 {group.total}）</button> : null}
        </p>
      ) : null}
      {d?.oldUnsorted ? <p className="field-hint">另有旧货 {d.oldUnsorted} 件在手上没上架，没列进来。<button type="button" className="od-link" onClick={() => goStock({ status: "inhand" })}>去整理</button> <button type="button" className="od-link" onClick={() => trade.open({ kind: "batchsell" })}>已经卖掉的，一次补记</button></p> : null}
    </section>
  );
}

function TodoRow({ item: t, trade, onOpenShipment, parcels }: { item: TodoItem; trade: Trade; onOpenShipment?: OpenShipment; parcels?: TodoParcels }) {
  const [busy, setBusy] = useState(false);
  const act = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true);
    await trade.act(run, done);
    setBusy(false);
  };
  const onPackage = PER_PACKAGE.includes(t.kind);
  const parcel = t.kind === "stale" || t.kind === "arriving" ? parcels?.of(t.packageId ?? "") : undefined;
  const open = () => {
    if (onPackage) onOpenShipment?.(t.orderId!, t.packageId, t.kind === "place" || t.kind === "number" ? PARCELS_CARD : undefined);
    else if (t.saleId) trade.openSale(t.saleId);
    else trade.open({ kind: "unit", id: t.unitId!, ...(t.pieces ? { pieces: t.pieces } : {}) });
  };
  /** 并成一行的，几件一起上架、改价 */
  const many = t.pieces ? ` ${t.pieces.length} 件` : ""; // 名字长的，标题末尾的「等 2 件」会被省略掉，按钮上再写一遍
  const list = () => trade.openUnit(t.pieces?.map((p) => p.id) ?? t.unitId!, "list");
  return (
    <li>
      <button type="button" className="trade-item" disabled={onPackage && !onOpenShipment} onClick={open}><Thumb src={t.thumb} name={t.title} /><span><strong>{t.title}</strong><small>{t.detail}</small></span></button>
      {t.kind === "stale" && onOpenShipment ? <button type="button" className="btn-secondary btn-sm" onClick={open}>去看看</button> : null}
      {(t.kind === "place" || t.kind === "number") && onOpenShipment ? <button type="button" className="btn-secondary btn-sm" onClick={open}>{t.kind === "place" ? "去选" : "去填"}</button> : null}
      {parcel ? <ReceivedButton shipment={parcel} receive={parcels!.receive} /> : null}
      {t.kind === "arriving" && !parcel ? <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act(() => receivePackages([t.packageId!]), "整个包裹已记成到手")}>已到手</button> : null}
      {t.kind === "check" ? <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act(() => checkUnits([t.unitId!], "done"), "验好了")}>验好了</button> : null}
      {t.kind === "unlisted" ? <button type="button" className="btn-secondary btn-sm" onClick={list}>上架{many}</button> : null}
      {t.kind === "unsold" ? <button type="button" className="btn-secondary btn-sm" onClick={list}>改价{many}</button> : null}
      {t.kind === "toship" ? <button type="button" className="btn-secondary btn-sm" onClick={() => trade.openSale(t.saleId!, "ship")}>记发货</button> : null}
    </li>
  );
}
