/**
 * Board shell: sidebar, top bar and the current view.
 *
 * Data comes from the TanStack Query layer (src/queries/boardData.ts);
 * navigation, ledger filters and order actions live in src/app/ hooks; the
 * larger views are in src/pages/.
 */
import { GlobalSearch } from "./components/GlobalSearch.tsx";
import { SearchReturnBar } from "./components/SearchReturnBar.tsx";
import { requestSearchOpen } from "./lib/globalSearch.ts";
import { presetCalendarDay } from "./lib/calendarNav.ts";
import { presetSettingsSection } from "./lib/settingsNav.ts";
import { openAiChat } from "./lib/aiChat.ts";
import { AiChatDrawer } from "./components/AiChatDrawer.tsx";
import { WorldClock } from "./components/WorldClock.tsx";
import { presetMapPackage } from "./lib/mapNav.ts";
import { presetWarehouseNew, presetWarehouseSelected } from "./lib/warehousesApi.ts";
import { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { lazyView } from "./app/lazyView.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HomeToday } from "./components/HomeToday.tsx";
import { HomeFlowPanel } from "./components/HomeFlowPanel.tsx";
import { fetchToday, TODAY_KEY, TRADE_KEY } from "./lib/stockApi.ts";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { BoardSidebar } from "./components/BoardSidebar.tsx";
import { BoardTopBar } from "./components/BoardTopBar.tsx";
import { DailySyncBar } from "./components/DailySyncBar.tsx";
import { HomeFlowBoard } from "./components/HomeFlowBoard.tsx";
import { Toast } from "./components/Toast.tsx";
import type { TrackWatchKindFilter } from "./components/TrackWatchBoard.tsx";
import { useBoardNav } from "./app/useBoardNav.ts";
import { useLedgerView } from "./app/useLedgerView.ts";
import { useOrderActions } from "./app/useOrderActions.ts";
import { BOARD_VIEW_LABEL, type BoardViewId } from "./lib/boardNav.ts";
import { PinnedAnalyses } from "./components/PinnedAnalyses.tsx";
import { SalesImportButton } from "./components/SalesImportButton.tsx";
import { pickRecentUpdates } from "./lib/recentUpdates.ts";
import { apiOrderToShipmentsCached } from "./lib/serverOrders.ts";
import { attachTags, useTags } from "./lib/tagsApi.ts";
import { attachCategories, useCategories } from "./lib/categoriesApi.ts";
import { withStaleWatch } from "./lib/staleWatch.ts";
import { trackWatchReportFor } from "./lib/trackWatchBoard.ts";
import { fetchSettings, type BoardSettings } from "./lib/settingsApi.ts";
import { useBoardData } from "./queries/boardData.ts";
import type { Shipment } from "./types.ts";

/*
 * Pages other than 主界面 are split into their own files and loaded on first
 * use, so opening the board downloads and parses only the shell + home view.
 * After the first paint they are fetched in the background (preloadViews),
 * so switching pages normally does not wait.
 */
const DetailView = lazyView(() => import("./pages/DetailView.tsx"), (m) => m.DetailView);
const TodayTasks = lazyView(() => import("./components/TodayTasks.tsx"), (m) => m.TodayTasks);
const ReviewQueue = lazyView(() => import("./components/ReviewQueue.tsx"), (m) => m.ReviewQueue);
const TrackWatchBoard = lazyView(
  () => import("./components/TrackWatchBoard.tsx"),
  (m) => m.TrackWatchBoard,
);
const LedgerPage = lazyView(() => import("./pages/LedgerPage.tsx"), (m) => m.LedgerPage);
const StockPage = lazyView(() => import("./pages/StockPage.tsx"), (m) => m.StockPage);
const SalesPage = lazyView(() => import("./pages/SalesPage.tsx"), (m) => m.SalesPage);
const RecentUpdates = lazyView(
  () => import("./components/RecentUpdates.tsx"),
  (m) => m.RecentUpdates,
);
const ToolsPage = lazyView(() => import("./pages/ToolsPage.tsx"), (m) => m.ToolsPage);
const ProvidersPage = lazyView(() => import("./pages/ProvidersPage.tsx"), (m) => m.ProvidersPage);
const ForwardingPage = lazyView(() => import("./pages/ForwardingPage.tsx"), (m) => m.ForwardingPage);
const WarehousesPage = lazyView(() => import("./pages/WarehousesPage.tsx"), (m) => m.WarehousesPage);
const EstimatorPage = lazyView(() => import("./pages/EstimatorPage.tsx"), (m) => m.EstimatorPage);
const TransitMapPage = lazyView(() => import("./pages/TransitMapPage.tsx"), (m) => m.TransitMapPage);
const FxPage = lazyView(() => import("./pages/FxPage.tsx"), (m) => m.FxPage);
const CalendarPage = lazyView(() => import("./pages/CalendarPage.tsx"), (m) => m.CalendarPage);
const BillPage = lazyView(() => import("./pages/BillPage.tsx"), (m) => m.BillPage);
const SettingsPage = lazyView(() => import("./pages/SettingsPage.tsx"), (m) => m.SettingsPage);
const AiAnalysisPage = lazyView(() => import("./pages/AiAnalysisPage.tsx"), (m) => m.AiAnalysisPage);
const AiAssistantPage = lazyView(() => import("./pages/AiAssistantPage.tsx"), (m) => m.AiAssistantPage);
const SetupWizard = lazyView(() => import("./components/SetupWizard.tsx"), (m) => m.SetupWizard);
const LAZY_VIEWS = [
  DetailView, TodayTasks, ReviewQueue, TrackWatchBoard, LedgerPage, RecentUpdates,
  StockPage, SalesPage, ToolsPage, ProvidersPage, ForwardingPage, FxPage, EstimatorPage, TransitMapPage, CalendarPage, BillPage, SettingsPage, SetupWizard, AiAnalysisPage, AiAssistantPage,
];

/** Fetch every page chunk once the browser is idle (errors ignored: lazy() retries on use). */
function preloadViews(): void {
  const run = () => {
    for (const v of LAZY_VIEWS) v.preload().catch(() => {});
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 3000 });
  else globalThis.setTimeout(run, 1500);
}

const RECENT_LIMIT = 8;

export default function App() {
  const { apiOnline, serverOrders, tasks, reviewItems, loadError, actions: data } =
    useBoardData();
  const nav = useBoardNav();
  const [toolsOrderId, setToolsOrderId] = useState<string | null>(null);
  const [focusReviewId, setFocusReviewId] = useState<string | null>(null);
  const [settings, setSettings] = useState<BoardSettings | null>(null);
  const [settingsError, setSettingsError] = useState("");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [trackWatchKind, setTrackWatchKind] = useState<TrackWatchKindFilter>(
    () => {
      if (typeof window === "undefined") return "all";
      try {
        const raw = window.localStorage.getItem("wuliu-track-kind-v1");
        if (
          raw === "all" ||
          raw === "stale" ||
          raw === "customs" ||
          raw === "no_tracking" ||
          raw === "no_events"
        ) {
          return raw;
        }
      } catch {
        /* ignore */
      }
      return "all";
    },
  );
  /** 物流动态检测 page; kept while a shipment's detail is open, reset when the filter changes. */
  const [trackWatchPage, setTrackWatchPage] = useState(1);
  const [trackWatchScrollRestore, setTrackWatchScrollRestore] = useState<
    number | null
  >(null);
  /** v2.25.0 从全局搜索打开的运单：返回条用的关键词和全部匹配 */
  const [searchCtx, setSearchCtx] = useState<{ query: string; ids: string[] } | null>(null);
  const [detailBack, setDetailBack] = useState({
    label: "返回看板",
    hint: "台账下钻",
  });
  const detailReturnRef = useRef<{
    view: BoardViewId;
    scrollY: number;
  } | null>(null);

  // Other pages: download in the background after the first paint.
  useEffect(() => {
    preloadViews();
  }, []);

  // Settings decide whether the first-run wizard shows; reread when the API comes back.
  // `#/preview/wizard` forces the Stitch _17 full-page gate for visual loop (even if setup done).
  useEffect(() => {
    if (!apiOnline) return;
    let cancelled = false;
    const forceWizard = /^#\/preview\/wizard\/?$/.test(String(location.hash || ""));
    fetchSettings()
      .then((s) => {
        if (cancelled) return;
        setSettings(s);
        setSettingsError("");
        if (s.setup.needed || forceWizard) setWizardOpen(true);
      })
      .catch((err) => !cancelled && setSettingsError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [apiOnline]);

  /**
   * The server ledger is the only source (方案 13). Old browser drafts are a
   * read-only archive that LocalDraftsBar (录入与运维) imports once.
   */
  const tagList = useTags(apiOnline);
  const categoryList = useCategories(apiOnline);
  const shipments: Shipment[] = useMemo(
    // v2.37.0 标签名字和颜色挂到运单上（清单、我的转运、搜索都读 s.tags）；v2.47.0 货物分类挂到 s.category
    () =>
      apiOnline
        ? attachCategories(attachTags(withStaleWatch(serverOrders.flatMap(apiOrderToShipmentsCached)), tagList.data), categoryList.data?.categories)
        : [],
    [apiOnline, serverOrders, tagList.data, categoryList.data],
  );

  // v2.17.2：清单筛选 / 计件、「最近更新」只在自己那页要即时；别的页用延后的那份，
  // 数据刚到（首屏）或点「完成」后，React 先画当前页，这些在后台分片算，不占一整块主线程。
  const deferredShipments = useDeferredValue(shipments);
  const onPage = nav.detailOpen ? null : nav.boardView;
  const ledger = useLedgerView(onPage === "ledger" ? shipments : deferredShipments, tagList.data, categoryList.data?.categories);
  const actions = useOrderActions({
    apiOnline,
    data,
    onCreated: () => ledger.setFilter("all"),
  });

  const recentSource = onPage === "recent" ? shipments : deferredShipments;
  const recentItems = useMemo(() => pickRecentUpdates(recentSource, RECENT_LIMIT), [recentSource]);
  // Sidebar badge = the 「轨迹停更」 chip on 物流动态检测 (Stitch _2), so the two numbers match.
  const trackWatchIssues = useMemo(
    () => trackWatchReportFor(shipments).counts.stale,
    [shipments],
  );
  // v3.1 首页的三个数和待处理；侧栏徽标也从这里来，几处数字一致
  const queryClient = useQueryClient();
  const today = useQuery({ queryKey: TODAY_KEY, queryFn: fetchToday, enabled: apiOnline, staleTime: 15_000 });
  const todo = (kinds: string[]) => (today.data?.todos ?? []).reduce((n, t) => n + (kinds.includes(t.kind) ? t.total : 0), 0);
  // 订单、包裹变了，库存跟着变
  const firstOrders = useRef(serverOrders);
  useEffect(() => {
    if (firstOrders.current === serverOrders) return;
    firstOrders.current = serverOrders;
    void queryClient.invalidateQueries({ queryKey: TRADE_KEY });
  }, [serverOrders, queryClient]);
  const navCounts = {
    stock: todo(["check", "unlisted", "unsold"]),
    sales: todo(["toship"]),
    tasks: tasks.length,
    review: reviewItems.length,
    trackWatch: trackWatchIssues,
    ledger: shipments.length,
    recent: recentItems.length,
  };

  function openShipment(pageId: string, from?: BoardViewId) {
    setSearchCtx(null);
    const hit = shipments.find((s) => (s.pageId || s.id) === pageId);
    if (hit?.serverOrderId) setToolsOrderId(hit.serverOrderId);
    const source = from || nav.boardView;
    detailReturnRef.current = { view: source, scrollY: window.scrollY };
    setTrackWatchScrollRestore(null);
    if (source === "trackWatch") {
      setDetailBack({
        label: "返回物流动态检测",
        hint:
          trackWatchKind === "stale"
            ? "返回时恢复「轨迹停更」筛选与滚动位置"
            : "返回时恢复筛选与滚动位置",
      });
    } else if (source === "home") {
      setDetailBack({ label: "返回主界面", hint: "返回主界面看板" });
    } else if (source === "forwarding") {
      setDetailBack({ label: "返回我的转运", hint: "返回我的转运并保留筛选与页码" });
    } else if (source === "warehouses") {
      setDetailBack({ label: "返回转运仓库", hint: "返回转运仓库并保留筛选和选中的仓库" });
    } else if (source === "ledger") {
      setDetailBack({ label: "返回清单", hint: "返回清单并保留筛选与分页" });
    } else {
      setDetailBack({
        label: "返回看板",
        hint: `返回${BOARD_VIEW_LABEL[source]}`,
      });
    }
    nav.openDetail(pageId);
  }

  /** 从库存、首页打开一单的运单详情 */
  function openOrder(orderId: string, packageId?: string) {
    const hit = shipments.find((s) => s.serverOrderId === orderId && (!packageId || s.serverPackageId === packageId)) ?? shipments.find((s) => s.serverOrderId === orderId);
    if (hit) openShipment(hit.pageId || hit.id);
    else actions.notify("看板里没找到这一单（可能已删除）", "error");
  }
  const refreshOrders = () => void data.refreshAll().catch(() => {});

  /** 清单搜索框填上关键词（原来顶栏回车的做法；全局搜索的 Shift+Enter / 订单「清单中查看」也用它） */
  function locateInLedger(q?: string) {
    nav.focusBoardSearch();
    if (q) {
      window.setTimeout(() => {
        const el = document.getElementById("board-search-input");
        if (el instanceof HTMLInputElement) {
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          if (set) set.call(el, q);
          else el.value = q;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }, 0);
    }
  }

  function backFromDetail() {
    setSearchCtx(null);
    const ret = detailReturnRef.current;
    detailReturnRef.current = null;
    nav.backToBoard();
    if (ret?.view === "trackWatch") {
      setTrackWatchScrollRestore(ret.scrollY);
      window.setTimeout(() => setTrackWatchScrollRestore(null), 400);
    } else if (ret) {
      const y = ret.scrollY;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    }
  }

  function openTrackStale() {
    setTrackWatchKind("stale");
    setTrackWatchPage(1);
    try {
      window.localStorage.setItem("wuliu-track-kind-v1", "stale");
    } catch {
      /* ignore */
    }
    setTrackWatchScrollRestore(null);
    nav.selectBoardView("trackWatch");
  }

  function openShipmentFromTrackWatch(pageId: string) {
    openShipment(pageId, "trackWatch");
  }

  const view = nav.detailOpen ? null : nav.boardView;
  const trackProviderName = settings?.provider?.activeName || null;

  // v2.57.0 世界时间：订单平台（判断发货地）
  const clockPlatforms = useMemo(() => [...new Set(shipments.map((x) => x.platform).filter(Boolean))], [shipments]);
  // v2.56.0 AI 抽屉「@ 引用运单」：看板里有服务端包裹的运单
  const chatPickList = useMemo(() => {
    const seen = new Set<string>();
    const out: { packageId: string; trackingNo: string; label: string }[] = [];
    for (const x of shipments) {
      if (!x.serverPackageId || !x.trackingNo || seen.has(x.serverPackageId)) continue;
      seen.add(x.serverPackageId);
      out.push({ packageId: x.serverPackageId, trackingNo: x.trackingNo, label: x.item || x.carrier || "" });
    }
    return out;
  }, [shipments]);

  return (
    <div
      className="app-shell"
      data-sidebar-collapsed={nav.sidebarCollapsed ? "true" : undefined}
    >
      {nav.navOpen ? (
        <button
          type="button"
          className="board-sidebar-backdrop"
          aria-label="关闭导航遮罩"
          onClick={() => nav.setNavOpen(false)}
        />
      ) : null}
      <BoardSidebar
        active={nav.boardView}
        onSelect={nav.selectBoardView}
        counts={navCounts}
        sourceName={apiOnline ? "服务端正式台账" : "服务端离线"}
        apiOnline={apiOnline}
        onCheckStatus={async () => {
          if (await data.recheckHealth()) await data.refreshAll().catch(() => {});
        }}
        mobileOpen={nav.navOpen}
        onCloseMobile={() => nav.setNavOpen(false)}
        collapsed={nav.sidebarCollapsed}
        onToggleCollapse={nav.toggleSidebar}
      />
      <div className="app-main" data-detail-open={nav.detailOpen ? "true" : undefined}>
        <header className="app-main-top stitch-main-top">
          <BoardTopBar
            extra={
              <>
                <WorldClock platforms={clockPlatforms} />
                <button type="button" className="board-topbar-theme-chip ai-chat-open" title="AI 助手（Ctrl+J）" aria-label="AI 助手（Ctrl+J）" onClick={() => openAiChat()}>
                  <span aria-hidden="true">✦</span> <span className="ai-chat-open-text">AI 助手</span> <kbd>Ctrl+J</kbd>
                </button>
              </>
            }
            title={nav.detailOpen ? "运单详情" : BOARD_VIEW_LABEL[nav.boardView]}
            sidebarCollapsed={nav.sidebarCollapsed}
            onToggleSidebar={nav.toggleSidebar}
            search={
              <GlobalSearch
                shipments={shipments}
                tasks={tasks}
                reviewItems={reviewItems}
                orders={serverOrders}
                onOpenShipment={(pageId, result) => {
                  openShipment(pageId);
                  setSearchCtx({ query: result.query, ids: result.matchIds });
                }}
                onLocate={locateInLedger}
                onOpenDay={(day) => {
                  presetCalendarDay(day);
                  nav.selectBoardView("calendar");
                }}
              />
            }
            onSearch={locateInLedger}
            canBack={nav.canBack}
            canForward={nav.canForward}
            onBack={nav.detailOpen ? backFromDetail : nav.historyBack}
            onForward={nav.historyForward}
          />
          {view === "home" ? (
            <DailySyncBar
              apiOnline={apiOnline}
              onSynced={data.refreshAll}
              compact
              onOpenMailSettings={() => {
                presetSettingsSection("intake");
                nav.selectBoardView("settings");
              }}
              onOpenBackupSettings={() => {
                presetSettingsSection("backup");
                nav.selectBoardView("settings");
              }}
            />
          ) : null}
        </header>

        <main className="app-main-body" id="board-main">
          <ErrorBoundary resetKey={`${view}|${nav.detailId ?? ""}`} page={nav.detailId ? "运单详情" : (view ?? undefined)}>
          <Suspense fallback={<p className="field-hint view-loading">加载中…</p>}>
          {nav.detailId && searchCtx ? (
            <SearchReturnBar
              query={searchCtx.query}
              ids={searchCtx.ids}
              current={nav.detailId}
              onBack={() => {
                const ctx = searchCtx;
                const current = nav.detailId!;
                backFromDetail();
                setSearchCtx(null);
                requestSearchOpen({ query: ctx.query, activeKey: `s:${current}` });
              }}
              onGo={(pageId) => {
                const hit = shipments.find((s) => (s.pageId || s.id) === pageId);
                if (hit?.serverOrderId) setToolsOrderId(hit.serverOrderId);
                nav.openDetail(pageId);
                window.scrollTo({ top: 0, behavior: "auto" });
              }}
              onClose={() => setSearchCtx(null)}
            />
          ) : null}
          {nav.detailId ? (
            <DetailView.View
              detailId={nav.detailId}
              shipments={shipments}
              data={data}
              actions={actions}
              onOpen={openShipment}
              onBack={backFromDetail}
              backLabel={detailBack.label}
              backHint={detailBack.hint}
              trackProviderName={trackProviderName}
              onOpenCalendar={() => nav.selectBoardView("calendar")}
              onOpenForwarding={() => nav.selectBoardView("forwarding")}
              onOpenMap={(packageId) => {
                presetMapPackage(packageId);
                nav.selectBoardView("transitMap");
              }}
              onOpenWarehouses={(id) => {
                if (id) presetWarehouseSelected(id);
                nav.selectBoardView("warehouses");
              }}
              onNewWarehouse={() => {
                presetWarehouseNew();
                nav.selectBoardView("warehouses");
              }}
              onOpenSettingsSection={(section) => {
                presetSettingsSection(section);
                nav.selectBoardView("settings");
              }}
            />
          ) : null}

          {view === "home" ? (
            <HomeToday
              apiOnline={apiOnline}
              tasks={tasks}
              notify={actions.notify}
              onOpenView={nav.selectBoardView}
              onOpenShipment={openOrder}
              onOrdersChanged={refreshOrders}
              onTasksChanged={data.refreshTasks}
            />
          ) : null}
          {view === "stock" ? <StockPage.View apiOnline={apiOnline} notify={actions.notify} onOrdersChanged={refreshOrders} onOpenShipment={openOrder} /> : null}
          {view === "sales" ? <SalesPage.View importButton={<SalesImportButton />} apiOnline={apiOnline} notify={actions.notify} onOrdersChanged={refreshOrders} onOpenShipment={openOrder} /> : null}
          {view === "home" ? (
            <HomeFlowPanel>
            <HomeFlowBoard
              shipments={shipments}
              categories={categoryList.data?.categories}
              counts={navCounts}
              apiOnline={apiOnline}
              onOpenView={nav.selectBoardView}
              onOpenTrackStale={openTrackStale}
              onOpenShipment={(pageId) => openShipment(pageId, "home")}
              tasks={tasks}
              reviewItems={reviewItems}
              onOpenMap={(packageId) => {
                if (packageId) presetMapPackage(packageId);
                nav.selectBoardView("transitMap");
              }}
            />
            </HomeFlowPanel>
          ) : null}
          {view === "home" ? <PinnedAnalyses onOpen={() => nav.selectBoardView("aiAnalysis")} /> : null}

          {view === "aiAssistant" ? (
            <AiAssistantPage.View
              onOpenShipment={(packageId) => {
                const hit = shipments.find((x) => x.serverPackageId === packageId);
                if (hit) openShipment(hit.pageId || hit.id, "aiAssistant");
                else actions.notify("看板里没找到这票（可能已删除）", "error");
              }}
              onOpenSettingsSection={(section) => {
                presetSettingsSection(section);
                nav.selectBoardView("settings");
              }}
              onOpenHome={() => nav.selectBoardView("home")}
              onNotify={(text, tone) => actions.notify(text, tone)}
              pickList={chatPickList}
            />
          ) : null}

          {view === "aiAnalysis" ? (
            <AiAnalysisPage.View
              onOpenShipment={(packageId) => {
                const hit = shipments.find((x) => x.serverPackageId === packageId);
                if (hit) openShipment(hit.pageId || hit.id, "aiAnalysis");
                else actions.notify("看板里没找到这票（可能已删除）", "error");
              }}
              onOpenSettingsSection={(section) => {
                presetSettingsSection(section);
                nav.selectBoardView("settings");
              }}
              onNotify={(text, tone) => actions.notify(text, tone)}
            />
          ) : null}

          {view === "tasks" ? (
            <TodayTasks.View
              tasks={tasks}
              reviewItems={reviewItems}
              shipments={shipments}
              apiOnline={apiOnline}
              onChanged={data.refreshTasks}
              onOpenReview={(reviewItemId) => {
                setFocusReviewId(reviewItemId);
                nav.selectBoardView("review");
              }}
              onOpenView={nav.selectBoardView}
              onOpenShipment={(pageId) => openShipment(pageId, "tasks")}
            />
          ) : null}

          {view === "review" ? (
            <ReviewQueue.View
              items={reviewItems}
              apiOnline={apiOnline}
              onChanged={data.refreshAfterReview}
              focusReviewId={focusReviewId}
              onFocusHandled={() => setFocusReviewId(null)}
              onOpenOrder={({ orderId, packageId }) => {
                const pageId = packageId
                  ? `server-${orderId}-${packageId}`
                  : shipments.find((s) => s.serverOrderId === orderId)?.pageId;
                if (pageId) openShipment(pageId);
              }}
            />
          ) : null}

          {view === "trackWatch" ? (
            <TrackWatchBoard.View
              shipments={shipments}
              apiOnline={apiOnline}
              onSelect={openShipmentFromTrackWatch}
              onPolled={data.refreshAll}
              kindFilter={trackWatchKind}
              onKindFilterChange={(next) => {
                setTrackWatchKind(next);
                setTrackWatchPage(1);
                try {
                  window.localStorage.setItem("wuliu-track-kind-v1", next);
                } catch {
                  /* ignore */
                }
              }}
              page={trackWatchPage}
              onPageChange={setTrackWatchPage}
              restoreScrollY={trackWatchScrollRestore}
            />
          ) : null}

          {view === "calendar" ? (
            <CalendarPage.View
              shipments={shipments}
              tasks={tasks}
              reviewItems={reviewItems}
              orders={serverOrders}
              apiOnline={apiOnline}
              onOpenShipment={(pageId) => openShipment(pageId)}
              onOpenReview={(reviewItemId) => {
                setFocusReviewId(reviewItemId);
                nav.selectBoardView("review");
              }}
              onOpenView={nav.selectBoardView}
              onTasksChanged={data.refreshTasks}
            />
          ) : null}

          {view === "ledger" ? (
            <LedgerPage.View
              shipments={shipments}
              view={ledger}
              apiOnline={apiOnline}
              loadError={loadError}
              actions={actions}
              onOpen={openShipment}
              onOpenView={nav.selectBoardView}
              onSynced={data.refreshAll}
            />
          ) : null}

          {view === "recent" ? (
            <RecentUpdates.View
              items={recentItems}
              apiOnline={apiOnline}
              onSelect={openShipment}
              onOpenView={nav.selectBoardView}
            />
          ) : null}

          {view === "tools" ? (
            <ToolsPage.View
              apiOnline={apiOnline}
              orders={serverOrders}
              shipments={shipments}
              preferredOrderId={toolsOrderId}
              data={data}
              actions={actions}
              reviewItems={reviewItems}
              onOpenReview={(reviewItemId) => {
                if (reviewItemId) setFocusReviewId(reviewItemId);
                nav.selectBoardView("review");
              }}
              onOpenSettings={() => {
                presetSettingsSection("intake");
                nav.selectBoardView("settings");
              }}
            />
          ) : null}

          {view === "providers" ? <ProvidersPage.View apiOnline={apiOnline} /> : null}

          {view === "forwarding" ? (
            <ForwardingPage.View
              shipments={shipments}
              orders={serverOrders}
              apiOnline={apiOnline}
              onOpenShipment={(pageId) => openShipment(pageId, "forwarding")}
              onOpenTools={() => nav.selectBoardView("tools")}
              onPolled={data.refreshAll}
              actions={actions}
              onOpenWarehouses={() => nav.selectBoardView("warehouses")}
            />
          ) : null}

          {view === "warehouses" ? (
            <WarehousesPage.View
              shipments={shipments}
              apiOnline={apiOnline}
              onOpenShipment={(pageId) => openShipment(pageId, "warehouses")}
              onOpenForwarding={() => nav.selectBoardView("forwarding")}
              onChanged={data.refreshAll}
              notify={actions.notify}
            />
          ) : null}

          {view === "transitMap" ? (
            <TransitMapPage.View
              apiOnline={apiOnline}
              shipments={shipments}
              onOpenShipment={(pageId) => openShipment(pageId, "transitMap")}
            />
          ) : null}

          {view === "estimator" ? (
            <EstimatorPage.View
              apiOnline={apiOnline}
              shipments={shipments}
              onOrdersChanged={data.refreshOrders}
              onOpenCalendar={() => nav.selectBoardView("calendar")}
            />
          ) : null}

          {view === "fx" ? (
            <FxPage.View
              apiOnline={apiOnline}
              orders={serverOrders}
              onOrdersChanged={data.refreshOrders}
              onCreateOrder={actions.createOrder}
              onOpenBill={() => nav.selectBoardView("bill")}
            />
          ) : null}

          {view === "bill" ? (
            <BillPage.View
              apiOnline={apiOnline}
              onOpenFx={() => nav.selectBoardView("fx")}
              onOpenOrder={(orderId) => {
                const hit = shipments.find((s) => s.serverOrderId === orderId);
                if (hit) openShipment(hit.pageId || hit.id);
              }}
            />
          ) : null}

          {view === "settings" ? (
            <SettingsPage.View
              settings={settings}
              loadError={apiOnline ? settingsError : "服务端离线"}
              onSettings={setSettings}
              onOpenProviders={() => nav.selectBoardView("providers")}
              onOpenWizard={() => setWizardOpen(true)}
              onOpenTools={() => nav.selectBoardView("tools")}
              onOpenUncategorized={() => {
                ledger.setCategory("__none");
                nav.selectBoardView("ledger");
              }}
              onRestoreDeleted={(ids) =>
                actions.restoreDeleted(ids, (orderId, packageId) =>
                  openShipment(`server-${orderId}-${packageId || `${orderId}-none`}`, "settings"),
                )
              }
              onNotify={(text, tone) => actions.notify(text, tone)}
              onOrdersChanged={() => data.refreshAll().catch(() => {})}
            />
          ) : null}
          </Suspense>
          </ErrorBoundary>
        </main>

        <footer className="colophon app-main-foot visually-hidden" aria-hidden="true">
          <p>{apiOnline ? "API 在线" : "API 离线"}</p>
        </footer>
      </div>
      {wizardOpen && settings ? (
        <Suspense fallback={null}>
        <SetupWizard.View
          settings={settings}
          onSettings={setSettings}
          onClose={() => setWizardOpen(false)}
          onOpenProviders={() => nav.selectBoardView("providers")}
          onSynced={() => data.refreshAll().catch(() => {})}
        />
        </Suspense>
      ) : null}
      <AiChatDrawer
        onOpenShipment={(packageId) => {
          const hit = shipments.find((x) => x.serverPackageId === packageId);
          if (hit) openShipment(hit.pageId || hit.id);
          else actions.notify("看板里没找到这票（可能已删除）", "error");
        }}
        onOpenSettingsSection={(section) => {
          presetSettingsSection(section);
          nav.selectBoardView("settings");
        }}
        onNotify={(text, tone) => actions.notify(text, tone)}
        pickList={chatPickList}
      />
      <Toast message={actions.toast} onDismiss={actions.dismissToast} />
    </div>
  );
}
