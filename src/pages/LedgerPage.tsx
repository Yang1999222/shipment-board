import { useEffect, useRef, useState } from "react";
import { hasDraft } from "../lib/addOrderDraft.ts";
import { AddOrderPanel } from "../components/AddOrderPanel.tsx";
import { BoardSearch } from "../components/BoardSearch.tsx";
import { FilterBar } from "../components/FilterBar.tsx";
import { OrderDrawer } from "../components/OrderDrawer.tsx";
import { PaginationBar } from "../components/PaginationBar.tsx";
import { PlatformFilter } from "../components/PlatformFilter.tsx";
import { TagFilter } from "../components/TagFilter.tsx";
import { CategoryStarter } from "../components/CategoryStarter.tsx";
import { CategoryFilter } from "../components/CategoryFilter.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CATEGORIES_KEY, CATEGORY_FILTER_TODO, applyCategory, categoryTree } from "../lib/categoriesApi.ts";
import { LedgerTable } from "../components/LedgerTable.tsx";
import { copyText } from "../lib/aboutApi.ts";
import {
  LEDGER_COLUMNS,
  anchorOf,
  intlNumbersOf,
  readLedgerColumns,
  toggleAllOnPage,
  toggleLedgerColumn,
  writeLedgerColumns,
  type LedgerColumnId,
} from "../lib/ledgerTable.ts";
import { LEDGER_PAGE_SIZE, type LedgerView } from "../app/useLedgerView.ts";
import type { OrderActions } from "../app/useOrderActions.ts";
import type { BoardViewId } from "../lib/boardNav.ts";
import { runDailySync } from "../lib/dailySync.ts";
import type { Shipment } from "../types.ts";
import { FORWARDING_KEY, fetchForwarding } from "../lib/forwardingApi.ts";
import { fetchOrderCosts, ORDER_COSTS_KEY } from "../lib/stockApi.ts";

/** 清单: Stitch filter card + bordered ledger table (server-backed). */
/** v2.29.0「只在备注 / 物流信息里提到」最多列几票 */
const MENTIONS_SHOWN = 20;
const EMPTY: ReadonlySet<string> = new Set();

export function LedgerPage({
  shipments,
  view,
  apiOnline,
  loadError,
  actions,
  onOpen,
  onOpenView,
  onOpenOrder,
  onSynced,
}: {
  shipments: Shipment[];
  view: LedgerView;
  apiOnline: boolean;
  loadError: string;
  actions: OrderActions;
  onOpen: (pageId: string) => void;
  /** v2.11.0 订单详情抽屉里的「在我的转运中查看」「在账单中查看」 */
  onOpenView?: (view: BoardViewId) => void;
  onOpenOrder?: (orderId: string, packageId?: string) => void;
  onSynced?: () => void | Promise<void>;
}) {
  const { paged, visible } = view;
  // v2.25.1 有没提交的草稿：回到清单时录入面板直接打开
  const [adding, setAdding] = useState(() => hasDraft("ledger-add-heading"));
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");
  // v2.11.0：点一行先打开订单详情抽屉（服务端的单）；本地 / Notion 快照的直接进详情。
  const [drawerFor, setDrawerFor] = useState<Shipment | null>(null);
  // v2.42.0 列显示设置（记在本机）
  const [columns, setColumns] = useState<LedgerColumnId[]>(() => readLedgerColumns());
  const setColumn = (id: LedgerColumnId) =>
    setColumns((prev) => {
      const next = toggleLedgerColumn(prev, id);
      writeLedgerColumns(next);
      return next;
    });
  // v2.42.0 当前页多选：换筛选、搜索、翻页就清空（key 变了就当没选）
  const selectionKey = [view.filter, view.platform, view.tag, view.category, view.deferredQuery, paged.page].join("\u0001");
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({ key: "", ids: new Set() });
  const selected = selection.key === selectionKey ? selection.ids : EMPTY;
  const pageShipments = paged.slice;
  const selectedShipments = pageShipments.filter((s) => selected.has(anchorOf(s)));
  const toggleRow = (anchor: string) => {
    const next = new Set(selected);
    if (next.has(anchor)) next.delete(anchor);
    else next.add(anchor);
    setSelection({ key: selectionKey, ids: next });
  };
  const toggleAll = () =>
    setSelection({ key: selectionKey, ids: toggleAllOnPage(selected, pageShipments.map(anchorOf)) });
  const clearSelection = () => setSelection({ key: selectionKey, ids: new Set() });
  // 列设置弹层：点外面关掉
  const colsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = colsRef.current;
      if (el?.open && !el.contains(e.target as Node)) el.open = false;
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);
  // 复制后的轻提示
  const [copyMsg, setCopyMsg] = useState("");
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
      setCopyMsg("");
    },
    [],
  );
  async function copyAndTell(text: string, what: string) {
    const ok = await copyText(text);
    setCopyMsg(ok ? `已复制${what}` : "复制失败：浏览器不让写剪贴板，请手动选中复制");
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopyMsg(""), 2400);
  }
  async function copySelectedIntl() {
    const nums = intlNumbersOf(selectedShipments);
    if (!nums.length) {
      setCopyMsg("所选运单都还没有国际段单号");
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopyMsg(""), 2400);
      return;
    }
    await copyAndTell(nums.join("\n"), ` ${nums.length} 个国际段单号（一行一个）`);
  }

  // v2.47.0 所选运单一起归到某个二级分类（或设成未分类）
  const qc = useQueryClient();
  // v3 每票标直邮 / 转运
  const forwarding = useQuery({
    queryKey: FORWARDING_KEY,
    queryFn: fetchForwarding,
    enabled: view.mentions.concat(pageShipments).some((s) => Boolean(s.serverPackageId)),
    staleTime: 30_000,
  }).data;
  const showCost = columns.includes("cost");
  const costs = useQuery({ queryKey: ORDER_COSTS_KEY, queryFn: fetchOrderCosts, enabled: apiOnline && showCost, staleTime: 60_000 }).data;
  const [classifying, setClassifying] = useState(false);
  async function classifySelected(value: string) {
    const orderIds = [...new Set(selectedShipments.map((s) => s.serverOrderId).filter((x): x is string => Boolean(x)))];
    if (!orderIds.length || !value) return;
    setClassifying(true);
    const r = await applyCategory(orderIds, value === "__none" ? null : value);
    setClassifying(false);
    if (!r.ok) {
      actions.notify(r.message, "error");
      return;
    }
    const name = value === "__none" ? "未分类" : `「${view.categories?.find((c) => c.id === value)?.name || "分类"}」`;
    actions.notify(`${r.changed} 单已归到${name}`);
    clearSelection();
    await Promise.all([qc.invalidateQueries({ queryKey: CATEGORIES_KEY }), onSynced?.()]);
  }

  const openRow = (s: Shipment) => (apiOnline && s.serverOrderId ? setDrawerFor(s) : onOpen(s.pageId || s.id));

  const pager = (label: string) => (
    <PaginationBar
      page={paged.page}
      totalPages={paged.totalPages}
      totalItems={visible.length}
      pageSize={LEDGER_PAGE_SIZE}
      onChange={view.setPage}
      label={label}
      unitHint={view.unitHint}
    />
  );

  async function syncNow() {
    if (syncBusy || !apiOnline) return;
    setSyncBusy(true);
    setSyncMsg("");
    try {
      const result = await runDailySync();
      setSyncMsg(
        result.ok
          ? `同步完成：${result.summary}`
          : `同步部分失败：${result.summary}`,
      );
      await onSynced?.();
    } catch (err) {
      setSyncMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  }

  return (
    <div className="ledger-stitch">
      <section className="ledger-toolbar" aria-label="清单筛选栏">
        <FilterBar
          value={view.filter}
          onChange={view.setFilter}
          shipments={shipments}
        />
        <div className="ledger-toolbar-actions">
          <button
            type="button"
            className={
              adding
                ? "btn-ghost btn-sm ledger-add-toggle"
                : "ledger-toolbar-secondary"
            }
            aria-expanded={adding}
            aria-controls="ledger-add-panel"
            onClick={() => setAdding((v) => !v)}
          >
            {adding ? "收起录入" : "录入新运单"}
          </button>
          <button
            type="button"
            className="ledger-toolbar-sync"
            disabled={!apiOnline || syncBusy}
            onClick={() => void syncNow()}
          >
            <span className="ledger-sync-icon" aria-hidden="true">
              ↻
            </span>
            {syncBusy ? "同步中…" : "立即同步"}
          </button>
        </div>
      </section>

      {adding ? (
        <div id="ledger-add-panel">
          <AddOrderPanel
            existingShipments={shipments}
            apiOnline={apiOnline}
            onConfirm={actions.createOrder}
            initialMode="manual"
            headingId="ledger-add-heading"
            onOpenOrder={onOpenOrder}
          />
        </div>
      ) : null}

      {loadError ? (
        <p className="form-msg form-msg-warn" role="status">
          {loadError}
        </p>
      ) : null}
      {syncMsg ? (
        <p className="form-msg" role="status">
          {syncMsg}
        </p>
      ) : null}

      <CategoryStarter
        enabled={apiOnline}
        onChanged={onSynced}
        onOpenUncategorized={() => {
          // 别的筛选都放开，不然没归上的会看不全
          view.setFilter("all");
          view.setPlatform("");
          view.setTag("");
          view.setQuery("");
          view.setCategory(CATEGORY_FILTER_TODO);
        }}
      />

      <details className="ledger-more-filters">
        <summary>
          更多筛选 · 平台{view.tagChoices.options.length ? " · 标签" : ""}{view.categories?.length || view.category ? " · 货物分类" : ""}
          {view.tag ? <span className="ledger-filter-on">已按标签筛选</span> : null}
          {view.category ? <span className="ledger-filter-on">已按分类筛选</span> : null}
        </summary>
        <PlatformFilter
          platforms={view.platforms}
          value={view.platform}
          onChange={view.setPlatform}
        />
        <TagFilter options={view.tagChoices.options} none={view.tagChoices.none} value={view.tag} onChange={view.setTag} />
        {/* 一个分类都没有时也能从「去分类」筛进来，要看得到、关得掉 */}
        {view.categories?.length || view.category ? (
          <CategoryFilter options={view.categoryChoices.options} none={view.categoryChoices.none} todo={view.categoryChoices.todo} value={view.category} onChange={view.setCategory} />
        ) : null}
      </details>

      {/* 顶栏搜索会把光标放进来，所以一直挂着，平时收起。有搜索词就不收：收起来表会往上跳，正要点的那一下就点空了 */}
      <div className="ledger-board-search-slot" data-active={view.query ? "true" : undefined}>
        <BoardSearch
          value={view.query}
          onChange={view.setQuery}
          resultCount={visible.length}
          totalCount={view.filtered.length}
          exact={view.exact}
          onOpenExact={onOpen}
        />
      </div>

      {visible.length === 0 ? (
        <p className="empty">
          {view.deferredQuery.trim()
            ? "没有匹配的运单，试试换个关键词或清除搜索。"
            : view.platform
              ? "这个平台下没有运单。"
              : view.tag
                ? "这个标签下没有运单。"
              : view.category
                ? "这个分类下没有运单。"
              : !apiOnline
                ? "服务端离线，读不到台账。启动 API（npm run server）后刷新。"
                : view.filter === "all"
                  ? "台账还是空的。点「录入新运单」，或打开「录入与运维」导入。"
                  : "这个筛选下没有运单。"}
        </p>
      ) : (
        <>
          {view.typo ? (
            <p className="search-typo-note" role="status">
              没有完全对得上「{view.deferredQuery.trim()}」的运单；下面是相近的 {view.visible.length} 票（可能打错了字，或单号差一两位）。
            </p>
          ) : null}
          {view.mentionsOnly ? (
            <p className="ledger-mention-note" role="status">
              没有运单号、订单号或商品名对得上「{view.deferredQuery.trim()}」的运单；下面是备注或物流信息里提到它的。
            </p>
          ) : null}
          <div className="ledger-tablebar">
            {selected.size ? (
              <div className="ledger-selbar" role="region" aria-label="已选运单">
                <span>
                  已选 <strong>{selected.size}</strong> 票（当前页）
                </span>
                <button type="button" className="ledger-toolbar-secondary" onClick={() => void copySelectedIntl()}>
                  批量复制所选国际单号
                </button>
                {view.categories?.some((c) => c.parentId) ? (
                  <select
                    className="ledger-classify"
                    aria-label="把所选运单归到货物分类"
                    value=""
                    disabled={classifying}
                    onChange={(e) => void classifySelected(e.target.value)}
                  >
                    <option value="">{classifying ? "归类中…" : "归类到…"}</option>
                    {categoryTree(view.categories).map(({ node, children }) =>
                      children.length ? (
                        <optgroup key={node.id} label={node.name}>
                          {children.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : null,
                    )}
                    <option value="__none">设为未分类</option>
                  </select>
                ) : null}
                <button type="button" className="btn-ghost btn-sm" onClick={clearSelection}>
                  取消选择
                </button>
              </div>
            ) : (
              <span className="ledger-tablebar-hint">{view.categories?.length ? "勾选几票可以一起归类、复制国际段单号" : "勾选几票可以一起复制国际段单号"}</span>
            )}
            <details
              ref={colsRef}
              className="ledger-columns"
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !colsRef.current?.open) return;
                e.stopPropagation();
                colsRef.current.open = false;
                colsRef.current.querySelector("summary")?.focus();
              }}
            >
              <summary>列显示设置</summary>
              <fieldset className="ledger-columns-panel">
                <legend className="visually-hidden">清单显示哪些列</legend>
                <p className="field-hint">「商品与路线」和「操作」总是显示。</p>
                {LEDGER_COLUMNS.map((c) => (
                  <label key={c.id} className="ledger-columns-option">
                    <input type="checkbox" checked={columns.includes(c.id)} onChange={() => setColumn(c.id)} />
                    {c.label}
                  </label>
                ))}
              </fieldset>
            </details>
          </div>
          <LedgerTable
            shipments={pageShipments}
            columns={columns}
            caption="运单清单"
            onSelect={openRow}
            onComplete={actions.completeShipment}
            onUndoComplete={actions.undoCompleteShipment}
            busyKeys={actions.busyKeys}
            selected={selected}
            onToggleRow={toggleRow}
            onToggleAll={toggleAll}
            onCopy={(text, what) => void copyAndTell(text, what)}
            forwarding={forwarding}
            costs={costs}
          />
          {pager("运单清单")}
        </>
      )}

      {view.mentions.length ? (
        <details className="ledger-mentions">
          <summary>
            另外 {view.mentions.length} 票只在备注或物流信息里提到「{view.deferredQuery.trim()}」
            <span>不是这个单号的运单，点开查看</span>
          </summary>
          <LedgerTable
            shipments={view.mentions.slice(0, MENTIONS_SHOWN)}
            columns={columns}
            caption="备注或物流信息里提到的运单"
            onSelect={openRow}
            onComplete={actions.completeShipment}
            onUndoComplete={actions.undoCompleteShipment}
            busyKeys={actions.busyKeys}
            onCopy={(text, what) => void copyAndTell(text, what)}
            forwarding={forwarding}
            costs={costs}
          />
          {view.mentions.length > MENTIONS_SHOWN ? (
            <p className="field-hint">只显示前 {MENTIONS_SHOWN} 票，搜索词再长一点可以缩小范围。</p>
          ) : null}
        </details>
      ) : null}

      <p className="ledger-copy-toast" role="status" aria-live="polite" data-show={copyMsg ? "true" : undefined}>
        {copyMsg}
      </p>

      {drawerFor ? (
        <OrderDrawer
          shipment={drawerFor}
          shipments={shipments}
          onClose={() => setDrawerFor(null)}
          onOrderChanged={onSynced}
          onOpenShipment={(pageId) => {
            setDrawerFor(null);
            onOpen(pageId);
          }}
          onOpenView={
            onOpenView
              ? (v) => {
                  setDrawerFor(null);
                  onOpenView(v);
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}
