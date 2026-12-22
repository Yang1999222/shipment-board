import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { StockQuery, TodoItem } from "../../shared/contracts/stock.ts";
import { TODO_LABEL, type TodoKind } from "../../shared/domain/stock.ts";
import type { BoardViewId } from "../lib/boardNav.ts";
import { checkUnits, fetchStock, fetchToday, presetSales, presetStock, receivePackages, stockKey, TODAY_KEY } from "../lib/stockApi.ts";
import { formatTaskDay, isDueByToday } from "../lib/taskList.ts";
import { completeTask, type ApiTask } from "../lib/tasksApi.ts";
import { isWorkTask } from "../../shared/domain/taskKind.ts";
import { PaginationBar } from "./PaginationBar.tsx";
import { CapitalBar } from "./stock/CapitalBar.tsx";
import { MailCheckNotice } from "./stock/MailCheck.tsx";
import { Profit, Thumb, yuan } from "./stock/parts.tsx";
import { StockTable } from "./stock/StockTable.tsx";
import { useTrade } from "./stock/useTrade.tsx";

const FIRST = 5;
const ROWS = 20;

/** 新首页（R3.1–R3.6）：三个数、今天要处理、工作待办、AI 小结、每件一行总表。 */
export function HomeToday({ apiOnline, tasks, notify, onOpenView, onOpenShipment, onOrdersChanged, onTasksChanged }: {
  apiOnline: boolean;
  tasks: ApiTask[];
  notify: (text: string, tone?: "error") => void;
  onOpenView: (view: BoardViewId) => void;
  onOpenShipment: (orderId: string, packageId?: string) => void;
  onOrdersChanged: () => void;
  onTasksChanged: () => void | Promise<void>;
}) {
  const today = useQuery({ queryKey: TODAY_KEY, queryFn: fetchToday, enabled: apiOnline, refetchInterval: 300_000 });
  const trade = useTrade({ notify, onOrdersChanged, onOpenShipment });
  const [tab, setTab] = useState<TodoKind | null>(null);
  const [all, setAll] = useState(false);
  const [page, setPage] = useState(1);
  const ask: StockQuery = { status: "instock", page, size: ROWS };
  const stock = useQuery({ queryKey: stockKey(ask), queryFn: () => fetchStock(ask), placeholderData: keepPreviousData, enabled: apiOnline });
  const d = today.data;
  const kind = tab ?? d?.todos.find((t) => t.total)?.kind ?? "stale";
  const group = d?.todos.find((t) => t.kind === kind);
  const goStock = (q: StockQuery) => {
    presetStock(q);
    onOpenView("stock");
  };
  const goSales = (status: string) => {
    presetSales({ status });
    onOpenView("sales");
  };

  if (today.error) return <p className="form-msg form-msg-error">{(today.error as Error).message}</p>;
  return (
    <div className="home-today" aria-busy={!d || undefined}>
      <div className="home-numbers">
        <a className="trade-panel home-number" href="#home-todo">
          <span>今天要处理</span>
          <strong>{d ? d.todoTotal : "…"}<small> 件</small></strong>
          <small>{d ? d.todos.filter((t) => t.total).map((t) => `${TODO_LABEL[t.kind]} ${t.total}`).join(" · ") || "都处理完了" : ""}</small>
        </a>
        <div className="trade-panel home-number">
          <span>占用资金</span>
          <button type="button" className="home-number-main" title="看都压在哪些货上" onClick={() => goStock({ status: "instock", sort: "cost" })}><strong>{d ? yuan(d.capital?.total) : "…"}</strong></button>
          {d?.capital ? <CapitalBar capital={d.capital} onPick={(status) => goStock({ status })} /> : null}
          {d?.uncosted ? <button type="button" className="od-link trade-left" onClick={() => goStock({ status: "instock", uncosted: true })}>另有 {d.uncosted} 件没填成本</button> : null}
        </div>
        <div className="trade-panel home-number">
          <span>本月利润（已实现）</span>
          <button type="button" className="home-number-main" title="看每笔怎么算的" onClick={() => goSales("all")}><strong>{d ? <Profit value={d.profitMonth?.realized} /> : "…"}</strong></button>
          <small>{d?.profitMonth ? <>预计还有 {yuan(d.profitMonth.expected)}{d.profitMonth.unknown ? `，另有 ${d.profitMonth.unknown} 笔没填成本` : ""}</> : ""}</small>
        </div>
      </div>

      {d?.summary ? <details className="trade-panel home-ai" open={d.summary.kind === "daily" || undefined}><summary>AI {d.summary.kind === "daily" ? "今日" : "本周"}小结</summary><p>{d.summary.content}</p></details> : null}

      <MailCheckNotice enabled={trade.full} onOpen={() => trade.open({ kind: "mail" })} />

      <div className="home-split">
        <section className="trade-panel" id="home-todo" aria-labelledby="home-todo-title">
          <h2 id="home-todo-title">今天要处理</h2>
          <div className="wh-seg trade-tabs" role="group" aria-label="要处理的种类">
            {(d?.todos ?? []).map((t) => <button key={t.kind} type="button" aria-pressed={kind === t.kind} data-empty={!t.total || undefined} onClick={() => { setTab(t.kind); setAll(false); }}>{TODO_LABEL[t.kind]}<small>{t.total}</small></button>)}
          </div>
          {group && !group.total ? <p className="trade-empty">{TODO_LABEL[kind]}：没有要处理的。</p> : null}
          <ul className="home-todos">
            {(group?.items ?? []).slice(0, all ? undefined : FIRST).map((t) => <TodoRow key={t.saleId ?? (kind === "stale" || kind === "arriving" ? t.packageId : t.unitId)} item={t} trade={trade} onOpenShipment={onOpenShipment} />)}
          </ul>
          {group && group.total > FIRST ? (
            <p className="home-todo-more">
              {!all ? <button type="button" className="od-link" onClick={() => setAll(true)}>再看 {Math.min(group.total, group.items.length) - FIRST} 条</button> : null}
              {group.total > group.items.length || all ? <button type="button" className="od-link" onClick={() => (kind === "toship" ? goSales("toship") : goStock({ todo: kind, status: "all" }))}>去批量处理（共 {group.total}）</button> : null}
            </p>
          ) : null}
          {d?.oldUnsorted ? <p className="field-hint">另有旧货 {d.oldUnsorted} 件在手上没上架，没列进来。<button type="button" className="od-link" onClick={() => goStock({ status: "inhand" })}>去整理</button></p> : null}
        </section>
        <WorkTasks tasks={tasks} notify={notify} onChanged={onTasksChanged} onOpen={() => onOpenView("tasks")} />
      </div>

      <section aria-labelledby="home-stock-title" className="home-stock">
        <div className="od-section-head"><h2 id="home-stock-title">手上所有的货</h2><button type="button" className="od-link" onClick={() => goStock({ status: "instock" })}>去库存总表筛选、批量处理</button></div>
        {stock.error ? <p className="form-msg form-msg-error">{(stock.error as Error).message}</p> : null}
        {stock.data && !stock.data.total ? <p className="trade-empty">还没有库存。订单里有商品时，这里会自动出现。</p> : null}
        {stock.data?.units.length ? (
          <>
            <StockTable units={stock.data.units} caption="手上所有的货" onOpen={(u) => trade.open({ kind: "unit", id: u.id })} onStep={(step, u) => (step === "ship" ? trade.openSale(u.sale!.id, "ship") : trade.open({ kind: step, units: [u] }))} />
            <PaginationBar page={stock.data.page} totalPages={Math.max(1, Math.ceil(stock.data.total / ROWS))} totalItems={stock.data.total} pageSize={ROWS} label="手上所有的货" unit="件货" onChange={setPage} />
          </>
        ) : null}
      </section>
      {trade.panel}
    </div>
  );
}

function TodoRow({ item: t, trade, onOpenShipment }: { item: TodoItem; trade: ReturnType<typeof useTrade>; onOpenShipment: (orderId: string, packageId?: string) => void }) {
  const [busy, setBusy] = useState(false);
  const act = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true);
    await trade.act(run, done);
    setBusy(false);
  };
  const open = () => {
    if (t.kind === "stale" || t.kind === "arriving") onOpenShipment(t.orderId!, t.packageId);
    else if (t.saleId) trade.openSale(t.saleId);
    else trade.open({ kind: "unit", id: t.unitId! });
  };
  return (
    <li>
      <button type="button" className="trade-item" onClick={open}><Thumb src={t.thumb} name={t.title} /><span><strong>{t.title}</strong><small>{t.detail}</small></span></button>
      {t.kind === "stale" ? <button type="button" className="btn-secondary btn-sm" onClick={open}>去看看</button> : null}
      {t.kind === "arriving" ? <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act(() => receivePackages([t.packageId!]), "整个包裹已记成到手")}>已到手</button> : null}
      {t.kind === "check" ? <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act(() => checkUnits([t.unitId!], "done"), "验好了")}>验好了</button> : null}
      {t.kind === "unlisted" ? <button type="button" className="btn-secondary btn-sm" onClick={() => trade.openUnit(t.unitId!, "list")}>上架</button> : null}
      {t.kind === "unsold" ? <button type="button" className="btn-secondary btn-sm" onClick={() => trade.openUnit(t.unitId!, "list")}>改价</button> : null}
      {t.kind === "toship" ? <button type="button" className="btn-secondary btn-sm" onClick={() => trade.openSale(t.saleId!, "ship")}>记发货</button> : null}
    </li>
  );
}

/** 工作待办单独一栏（R3.5），和货物的事分开。 */
function WorkTasks({ tasks, notify, onChanged, onOpen }: { tasks: ApiTask[]; notify: (t: string, tone?: "error") => void; onChanged: () => void | Promise<void>; onOpen: () => void }) {
  const [now] = useState(() => Date.now());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const work = tasks.filter((t) => isWorkTask(t) && !gone.has(t.id));
  const done = async (t: ApiTask) => {
    setGone(new Set(gone).add(t.id));
    try {
      await completeTask(t.id);
      await onChanged();
    } catch (e) {
      setGone((old) => new Set([...old].filter((id) => id !== t.id)));
      notify((e as Error).message, "error");
    }
  };
  return (
    <section className="trade-panel" aria-labelledby="home-work-title">
      <div className="od-section-head"><h2 id="home-work-title">工作待办</h2><button type="button" className="od-link" onClick={onOpen}>全部 / 新建</button></div>
      {work.length ? (
        <ul className="home-work">
          {work.slice(0, 8).map((t) => (
            <li key={t.id}><label className="trade-check"><input type="checkbox" className="ledger-check" checked={false} onChange={() => void done(t)} /><span>{t.title}{t.dueAt ? <small data-late={isDueByToday(t, now) || undefined}>{formatTaskDay(t.dueAt, now)}</small> : null}</span></label></li>
          ))}
        </ul>
      ) : <p className="trade-empty">没有工作待办。</p>}
      {work.length > 8 ? <button type="button" className="od-link trade-left" onClick={onOpen}>还有 {work.length - 8} 条</button> : null}
    </section>
  );
}
