import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { summaryName } from "../../shared/domain/aiSummary.ts";
import type { StockQuery } from "../../shared/contracts/stock.ts";
import { TODO_LABEL } from "../../shared/domain/stock.ts";
import type { TidyKind } from "../../shared/domain/tidy.ts";
import { turnStarterOn } from "../lib/categoryStarter.ts";
import type { BoardViewId } from "../lib/boardNav.ts";
import { taskMailId, type MailTarget } from "../lib/mailNav.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";
import { fetchStock, fetchToday, HOME_STOCK, presetSales, presetStock, stockKey, TODAY_KEY } from "../lib/stockApi.ts";
import { formatTaskDay, isDueByToday } from "../lib/taskList.ts";
import { completeTask, reopenTask, type ApiTask } from "../lib/tasksApi.ts";
import { isWorkTask } from "../../shared/domain/taskKind.ts";
import type { Shipment } from "../types.ts";
import { HomeQuickEntry } from "./HomeQuickEntry.tsx";
import { PaginationBar } from "./PaginationBar.tsx";
import type { Receive } from "./ReceivedButton.tsx";
import { undoToast, type Notify } from "./Toast.tsx";
import { CapitalBar } from "./stock/CapitalBar.tsx";
import { Profit, yuan } from "./stock/parts.tsx";
import { StockTable } from "./stock/StockTable.tsx";
import { RefundMailDrawer } from "./tidy/RefundMailDrawer.tsx";
import { TidyPanel } from "./TidyPanel.tsx";
import { TodoPanel } from "./stock/TodoPanel.tsx";
import { useTrade } from "./stock/useTrade.tsx";
import { useNow } from "../lib/useNow.ts";

const ROWS = HOME_STOCK.size!;

/** 新首页（R3.1–R3.6）：三个数、今天要处理、工作待办、录入与运维的快捷入口、AI 小结、每件一行总表。 */
export function HomeToday({ apiOnline, tasks, notify, onOpenView, onOpenShipment, onOpenMail, onOpenUncategorized, onOrdersChanged, onTasksChanged, shipments, receive }: {
  apiOnline: boolean;
  tasks: ApiTask[];
  /** 「今天要处理」里说包裹的那几行，直接能点「已签收」 */
  shipments: Shipment[];
  receive: Receive;
  notify: Notify;
  onOpenView: (view: BoardViewId, opts?: { top?: boolean }) => void;
  onOpenShipment: (orderId: string, packageId?: string) => void;
  /** 待办是在信上标的「要处理」：打开那封信。没给 = 这个人看不了信 */
  onOpenMail?: (target: MailTarget) => void;
  /** 打开清单并筛出没分类的 */
  onOpenUncategorized: () => void;
  onOrdersChanged: () => void;
  onTasksChanged: () => void | Promise<void>;
}) {
  const today = useQuery({ queryKey: TODAY_KEY, queryFn: fetchToday, enabled: apiOnline, refetchInterval: 300_000 });
  const trade = useTrade({ notify, onOrdersChanged, onOpenShipment });
  const [page, setPage] = useState(1);
  const [refunds, setRefunds] = useState(false);
  const ask: StockQuery = { ...HOME_STOCK, page };
  const stock = useQuery({ queryKey: stockKey(ask), queryFn: () => fetchStock(ask), placeholderData: keepPreviousData, enabled: apiOnline });
  const d = today.data;
  const byPackage = useMemo(() => new Map(shipments.map((s) => [s.serverPackageId, s])), [shipments]);
  const goStock = (q: StockQuery) => {
    presetStock(q);
    onOpenView("stock");
  };
  const goSales = (status: string) => {
    presetSales({ status });
    onOpenView("sales");
  };

  const openTidy = (kind: TidyKind) => {
    if (kind === "review") onOpenView("review");
    // 还没建过分类时，清单顶上有「一键加常用分类」
    else if (kind === "category") {
      turnStarterOn();
      onOpenUncategorized();
    }
    else if (kind === "mail") trade.open({ kind: "mail" });
    else if (kind === "dup") trade.open({ kind: "dups" });
    else if (kind === "price") trade.open({ kind: "prices" });
    else if (kind === "names") trade.open({ kind: "names" });
    else if (kind === "fee") trade.open({ kind: "fees" });
    else if (kind === "refund") setRefunds(true);
  };

  if (today.error) return <p className="form-msg form-msg-error">{(today.error as Error).message}</p>;
  return (
    <div className="home-today" aria-busy={!d || undefined}>
      <div className="home-numbers">
        <a className="trade-panel home-number" href="#home-todo" onClick={(e) => {
          // 只滚下去，不改网址：改了会在浏览器历史里多一条，按后退像没反应
          e.preventDefault();
          document.getElementById("home-todo")?.scrollIntoView({ behavior: "smooth" });
        }}>
          <span>今天要处理</span>
          <strong>{d ? d.todoTotal : "…"}<small> 件</small></strong>
          <small>{d ? d.todos.filter((t) => t.total).map((t) => `${TODO_LABEL[t.kind]} ${t.total}`).join(" · ") || "都处理完了" : ""}</small>
        </a>
        <div className="trade-panel home-number">
          <span>占用资金</span>
          <button type="button" className="home-number-main" title="看都压在哪些货上" onClick={() => goStock({ status: "instock", sort: "cost" })}><strong>{d ? yuan(d.capital?.total) : "…"}</strong></button>
          {d?.capital ? <CapitalBar capital={d.capital} onPick={(status) => goStock({ status })} /> : null}
          {d?.uncosted ? <button type="button" className="od-link trade-left" onClick={() => trade.open({ kind: "prices" })}>另有 {d.uncosted} 件没填成本，去补价格</button> : null}
        </div>
        <div className="trade-panel home-number">
          <span>本月利润（已实现）</span>
          <button type="button" className="home-number-main" title="看每笔怎么算的" onClick={() => goSales("all")}><strong>{d ? <Profit value={d.profitMonth?.realized} /> : "…"}</strong></button>
          <small>{d?.profitMonth ? <>预计还有 {yuan(d.profitMonth.expected)}{d.profitMonth.unknown ? `，另有 ${d.profitMonth.unknown} 笔没填成本` : ""}</> : ""}</small>
        </div>
      </div>

      <div className="home-split">
        <TodoPanel today={d} trade={trade} onOpenShipment={onOpenShipment} goStock={goStock} goSales={goSales} parcels={{ receive, of: (id) => byPackage.get(id) }} />
        <div className="home-side">
          <WorkTasks tasks={tasks} notify={notify} onChanged={onTasksChanged} onOpen={() => onOpenView("tasks")} onOpenMail={onOpenMail} onOpenParcel={(packageId) => { const s = byPackage.get(packageId); if (s?.serverOrderId) onOpenShipment(s.serverOrderId, packageId); }} />
          <HomeQuickEntry apiOnline={apiOnline} onOpenView={onOpenView} />
        </div>
      </div>

      <TidyPanel enabled={apiOnline} onOpen={openTidy} />

      {d?.summary ? <details className="trade-panel home-ai" open={d.summary.kind === "daily" || undefined}><summary>AI {summaryName(d.summary, d.day)}小结<small title="之后的变化不在里面，上面的数是现在的">{shanghaiMinute(Date.parse(d.summary.createdAt)).slice(5)} 写的</small></summary><p>{d.summary.content}</p></details> : null}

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
      {refunds ? <RefundMailDrawer trade={trade} onClose={() => setRefunds(false)} onOpenShipment={(id) => { setRefunds(false); onOpenShipment(id); }} /> : null}
    </div>
  );
}

/** 工作待办单独一栏（R3.5），和货物的事分开。在信上标的「要处理」（§2.2.2）、「去取件」要人去办，也列在这里，能直接看那封信、那个包裹。 */
function WorkTasks({ tasks, notify, onChanged, onOpen, onOpenMail, onOpenParcel }: { tasks: ApiTask[]; notify: Notify; onChanged: () => void | Promise<void>; onOpen: () => void; onOpenMail?: (target: MailTarget) => void; onOpenParcel: (packageId: string) => void }) {
  const now = useNow();
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const work = tasks.filter((t) => (isWorkTask(t) || taskMailId(t) || t.type === "pickup") && !gone.has(t.id));
  const done = async (t: ApiTask) => {
    setGone((old) => new Set(old).add(t.id));
    try {
      const r = await completeTask(t.id);
      if (!r.ok) throw new Error(r.message || "没存上，再点一次");
      notify(`已完成：${t.title}`, "ok", ...undoToast(() => void undo(t)));
      await onChanged();
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      // 列表已经是新的：不再记着，在待办页恢复以后这里才看得到
      setGone((old) => new Set([...old].filter((id) => id !== t.id)));
    }
  };
  const undo = async (t: ApiTask) => {
    const r = await reopenTask(t.id).catch((e: Error) => ({ ok: false, message: e.message }));
    if (!r.ok) return notify(r.message || "没恢复成，去「全部」里再试", "error");
    notify(`已恢复：${t.title}`);
    await onChanged();
  };
  return (
    <section className="trade-panel" aria-labelledby="home-work-title">
      <div className="od-section-head"><h2 id="home-work-title">工作待办</h2><button type="button" className="od-link" onClick={onOpen}>全部 / 新建</button></div>
      {work.length ? (
        <ul className="home-work">
          {work.slice(0, 8).map((t) => {
            const mailId = taskMailId(t);
            return <li key={t.id}><label className="trade-check"><input type="checkbox" className="ledger-check" checked={false} onChange={() => void done(t)} /><span>{t.title}{t.dueAt ? <small data-late={isDueByToday(t, now) || undefined}>{formatTaskDay(t.dueAt, now)}</small> : null}</span></label>{mailId && onOpenMail ? <button type="button" className="od-link" aria-label={`看信：${t.title}`} onClick={() => onOpenMail({ id: mailId })}>看信</button> : t.type === "pickup" && t.objectType === "package" && t.objectId ? <button type="button" className="od-link" aria-label={`看包裹：${t.title}`} onClick={() => onOpenParcel(t.objectId!)}>看包裹</button> : null}</li>;
          })}
        </ul>
      ) : <p className="trade-empty">没有工作待办。</p>}
      {work.length > 8 ? <button type="button" className="od-link trade-left" onClick={onOpen}>还有 {work.length - 8} 条</button> : null}
    </section>
  );
}
