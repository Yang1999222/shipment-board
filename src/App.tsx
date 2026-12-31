/**
 * Board shell: sidebar, top bar and the current view. Visited pages stay
 * mounted but hidden (KeepPage), so coming back finds them as they were.
 *
 * Data comes from the TanStack Query layer (src/queries/boardData.ts);
 * navigation, ledger filters and order actions live in src/app/ hooks; the
 * larger views are in src/pages/.
 */
import { goToCard } from "./lib/goToCard.ts";
import { GlobalSearch } from "./components/GlobalSearch.tsx";
import { SearchReturnBar } from "./components/SearchReturnBar.tsx";
import { requestSearchOpen } from "./lib/globalSearch.ts";
import { presetCalendarDay } from "./lib/calendarNav.ts";
import { presetSettingsSection } from "./lib/settingsNav.ts";
import { openAiChat } from "./lib/aiChat.ts";
import { AiChatDrawer } from "./components/AiChatDrawer.tsx";
import { WorldClock } from "./components/WorldClock.tsx";
import { presetMail, type MailTarget } from "./lib/mailNav.ts";
import { presetMapPackage } from "./lib/mapNav.ts";
import { usePageTop } from "./lib/pageTop.ts";
import { presetWarehouseNew, presetWarehouseSelected } from "./lib/warehousesApi.ts";
import { startTransition, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { KeepPage } from "./app/KeepPage.tsx";
import { StalePageBar } from "./components/StalePageBar.tsx";
import { loadPages, pageView } from "./app/lazyView.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HomeToday } from "./components/HomeToday.tsx";
import { HomeFlowPanel } from "./components/HomeFlowPanel.tsx";
import { fetchStock, fetchToday, HOME_STOCK, stockKey, TODAY_KEY, TRADE_KEY } from "./lib/stockApi.ts";
import { PARCELS_KEY } from "./lib/parcelsApi.ts";
import { BoardSidebar } from "./components/BoardSidebar.tsx";
import { BoardTopBar } from "./components/BoardTopBar.tsx";
import { DailySyncBar } from "./components/DailySyncBar.tsx";
import { HomeFlowBoard } from "./components/HomeFlowBoard.tsx";
import { Toast } from "./components/Toast.tsx";
import type { TrackWatchKindFilter } from "./components/TrackWatchBoard.tsx";
import { useBoardNav } from "./app/useBoardNav.ts";
import { useLedgerView } from "./app/useLedgerView.ts";
import { useOrderActions } from "./app/useOrderActions.ts";
import { BOARD_VIEW_LABEL, canOpenView, type BoardViewId } from "./lib/boardNav.ts";
import { PinnedAnalyses } from "./components/PinnedAnalyses.tsx";
import { SalesImportButton } from "./components/SalesImportButton.tsx";
import { pickRecentUpdates } from "./lib/recentUpdates.ts";
import { apiOrderToShipmentsCached, withSameNames } from "./lib/serverOrders.ts";
import { withArrivalKind } from "./lib/arrivalKind.ts";
import { FORWARDING_KEY, fetchForwarding } from "./lib/forwardingApi.ts";
import { attachTags, useTags } from "./lib/tagsApi.ts";
import { attachCategories, CATEGORY_FILTER_TODO, useCategories } from "./lib/categoriesApi.ts";
import { withStaleWatch } from "./lib/staleWatch.ts";
import { useStaleCount } from "./lib/useTrackWatch.ts";
import { useMe } from "./lib/useMe.ts";
import { fetchSettings, type BoardSettings } from "./lib/settingsApi.ts";
import { useBoardData } from "./queries/boardData.ts";
import type { Shipment } from "./types.ts";

/*
 * Pages other than 主界面 are split into their own files and loaded on first
 * use, so opening the board downloads and parses only the shell + home view.
 * Once the first screen has its data they are fetched in the background
 * (preloadViews), so switching pages normally does not wait. The build packs
 * them into one file (vite.config.ts · chunkFiles).
 */
const DetailView = pageView(() => import("./pages/DetailView.tsx"), (m) => m.DetailView);
const TodayTasks = pageView(() => import("./components/TodayTasks.tsx"), (m) => m.TodayTasks);
const MailInbox = pageView(() => import("./components/MailInbox.tsx"), (m) => m.MailInbox);
const ReviewQueue = pageView(() => import("./components/ReviewQueue.tsx"), (m) => m.ReviewQueue);
const TrackWatchBoard = pageView(
  () => import("./components/TrackWatchBoard.tsx"),
  (m) => m.TrackWatchBoard,
);
const LedgerPage = pageView(() => import("./pages/LedgerPage.tsx"), (m) => m.LedgerPage);
const StockPage = pageView(() => import("./pages/StockPage.tsx"), (m) => m.StockPage);
const StockDelete = pageView(() => import("./components/StockDelete.tsx"), (m) => m.StockDelete);
const SalesPage = pageView(() => import("./pages/SalesPage.tsx"), (m) => m.SalesPage);
const RecentUpdates = pageView(
  () => import("./components/RecentUpdates.tsx"),
  (m) => m.RecentUpdates,
);
const ToolsPage = pageView(() => import("./pages/ToolsPage.tsx"), (m) => m.ToolsPage);
const ProvidersPage = pageView(() => import("./pages/ProvidersPage.tsx"), (m) => m.ProvidersPage);
const ForwardingPage = pageView(() => import("./pages/ForwardingPage.tsx"), (m) => m.ForwardingPage);
const WarehousesPage = pageView(() => import("./pages/WarehousesPage.tsx"), (m) => m.WarehousesPage);
const EstimatorPage = pageView(() => import("./pages/EstimatorPage.tsx"), (m) => m.EstimatorPage);
const TransitMapPage = pageView(() => import("./pages/TransitMapPage.tsx"), (m) => m.TransitMapPage);
const FxPage = pageView(() => import("./pages/FxPage.tsx"), (m) => m.FxPage);
const CalendarPage = pageView(() => import("./pages/CalendarPage.tsx"), (m) => m.CalendarPage);
const BillPage = pageView(() => import("./pages/BillPage.tsx"), (m) => m.BillPage);
const SettingsPage = pageView(() => import("./pages/SettingsPage.tsx"), (m) => m.SettingsPage);
const AiAnalysisPage = pageView(() => import("./pages/AiAnalysisPage.tsx"), (m) => m.AiAnalysisPage);
const AiAssistantPage = pageView(() => import("./pages/AiAssistantPage.tsx"), (m) => m.AiAssistantPage);
const SetupWizard = pageView(() => import("./components/SetupWizard.tsx"), (m) => m.SetupWizard);
/** Fetch every page chunk once the browser is idle. */
function preloadViews(): void {
  const run = () => void loadPages();
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 3000 });
  else globalThis.setTimeout(run, 1500);
}

const RECENT_LIMIT = 8;

/**
 * 整本台账什么时候开始算。2000 单要算 0.1 秒，首页的三个数和货表用不着它：打开的是首页，就先让它们上屏，
 * 台账（侧栏的数字、搜索、别的页面）随后在后台算。打开的是别的页面、已经换页，马上算；数据迟迟不来，最多等 1.5 秒。
 */
function useBookOpen(onHome: boolean, homeAnswered: boolean): boolean {
  const [open, setOpen] = useState(!onHome);
  const goods = useQuery({ queryKey: stockKey(HOME_STOCK), queryFn: () => fetchStock(HOME_STOCK), enabled: false });
  const ready = !onHome || (homeAnswered && goods.isFetched);
  useEffect(() => {
    if (open) return;
    const start = () => startTransition(() => setOpen(true));
    const timer = window.setTimeout(start, ready ? 0 : 1500);
    return () => window.clearTimeout(timer);
  }, [open, ready]);
  return open || !onHome;
}

export default function App() {
  const { apiOnline, serverOrders, ordersLoaded, tasks, reviewItems, loadError, actions: data } =
    useBoardData();
  const nav = useBoardNav();
  const me = useMe(apiOnline);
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
  /** v2.25.0 从全局搜索打开的运单：返回条用的关键词和全部匹配 */
  const [searchCtx, setSearchCtx] = useState<{ query: string; ids: string[] } | null>(null);

  // 换页时，订单、待办、核实超过 30 秒没读就重读（v3.4.0）
  const spot = `${nav.boardView}|${nav.detailId ?? ""}`;
  useEffect(() => {
    if (apiOnline) void data.refreshStale();
  }, [spot, apiOnline, data]);

  // v3.1 首页的三个数和待处理；侧栏徽标也从这里来，几处数字一致
  const queryClient = useQueryClient();
  const today = useQuery({ queryKey: TODAY_KEY, queryFn: fetchToday, enabled: apiOnline, staleTime: 15_000 });
  const bookOpen = useBookOpen(!nav.detailOpen && nav.boardView === "home", today.isFetched);

  // Other pages: download in the background, after the first screen has its data.
  useEffect(() => {
    if (bookOpen) preloadViews();
  }, [bookOpen]);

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
  const forwarding = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, enabled: apiOnline, staleTime: 60_000 });
  const shipments: Shipment[] = useMemo(
    // v2.37.0 标签名字和颜色挂到运单上（清单、我的转运、搜索都读 s.tags）；v2.47.0 货物分类挂到 s.category
    () =>
      apiOnline && bookOpen
        ? attachCategories(attachTags(withStaleWatch(withArrivalKind(withSameNames(serverOrders.flatMap(apiOrderToShipmentsCached)), forwarding.data)), tagList.data), categoryList.data?.categories)
        : [],
    [apiOnline, bookOpen, serverOrders, forwarding.data, tagList.data, categoryList.data],
  );

  // v2.17.2：清单筛选 / 计件、「最近更新」只在自己那页要即时；别的页用延后的那份，
  // 数据刚到（首屏）或点「已签收」后，React 先画当前页，这些在后台分片算，不占一整块主线程。
  const deferredShipments = useDeferredValue(shipments);
  const onPage = nav.detailOpen ? null : nav.boardView;
  const ledger = useLedgerView(onPage === "ledger" ? shipments : deferredShipments, tagList.data, categoryList.data?.categories, categoryList.data?.leftOut);
  const actions = useOrderActions({
    apiOnline,
    data,
    forwarding: forwarding.data,
    onCreated: () => ledger.setFilter("all"),
  });
  const receive = { onReceived: actions.completeShipment, busyKeys: actions.busyKeys };

  const recentSource = onPage === "recent" ? shipments : deferredShipments;
  const recentItems = useMemo(() => pickRecentUpdates(recentSource, RECENT_LIMIT), [recentSource]);
  // Sidebar badge = the 「轨迹停更」 chip on 物流动态检测 (Stitch _2), so the two numbers match.
  const trackWatchIssues = useStaleCount(shipments);
  const todo = (kinds: string[]) => (today.data?.todos ?? []).reduce((n, t) => n + (kinds.includes(t.kind) ? t.total : 0), 0);
  // 订单、包裹变了，库存和运单详情里的「包裹和商品」跟着变。第一次读到的不算变：三个数和货表是同时去要的，别再要一遍
  const lastOrders = useRef(ordersLoaded ? serverOrders : null);
  useEffect(() => {
    if (!ordersLoaded || lastOrders.current === serverOrders) return;
    const first = !lastOrders.current;
    lastOrders.current = serverOrders;
    if (first) return;
    void queryClient.invalidateQueries({ queryKey: TRADE_KEY });
    void queryClient.invalidateQueries({ queryKey: PARCELS_KEY });
  }, [serverOrders, ordersLoaded, queryClient]);
  const navCounts = {
    stock: todo(["check", "unlisted", "unsold"]),
    sales: todo(["toship"]),
    tasks: tasks.length,
    review: reviewItems.length,
    trackWatch: trackWatchIssues,
    ledger: shipments.length,
    recent: recentItems.length,
  };

  function openShipment(pageId: string) {
    setSearchCtx(null);
    const hit = shipments.find((s) => (s.pageId || s.id) === pageId);
    if (hit?.serverOrderId) setToolsOrderId(hit.serverOrderId);
    nav.openDetail(pageId);
  }

  /** 从库存、首页打开一单的运单详情。刚打开看板、台账还没算好就点了：记着，算好马上打开 */
  const [openSoon, setOpenSoon] = useState<{ orderId: string; packageId?: string; card?: string } | null>(null);
  const bookReady = (bookOpen && ordersLoaded) || Boolean(loadError);
  useEffect(() => {
    if (!bookReady || !openSoon) return;
    setOpenSoon(null);
    openOrder(openSoon.orderId, openSoon.packageId, openSoon.card);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookReady, openSoon]);
  function openOrder(orderId: string, packageId?: string, card?: string) {
    if (!bookReady) return setOpenSoon({ orderId, packageId, card });
    const hit = shipments.find((s) => s.serverOrderId === orderId && (!packageId || s.serverPackageId === packageId)) ?? shipments.find((s) => s.serverOrderId === orderId);
    if (hit) {
      openShipment(hit.pageId || hit.id);
      if (card) goToCard(card);
    } else actions.notify("看板里没找到这一单（可能已删除）", "error");
  }
  const refreshOrders = () => void data.refreshAll().catch(() => {});

  /** 打开「收到的邮件」：某一次拉的，或者某一封 */
  function openMail(target: MailTarget) {
    presetMail(target);
    nav.selectBoardView("mail");
  }
  /** 看不了那一页的人，通过去的按键都不给 */
  const toMail = canOpenView("mail", me?.role) ? openMail : undefined;

  /** 到清单里看待分类的：别的筛选都放开，不然会看不全 */
  function openUncategorized() {
    ledger.setFilter("all");
    ledger.setPlatform("");
    ledger.setTag("");
    ledger.setQuery("");
    ledger.setCategory(CATEGORY_FILTER_TODO);
    nav.selectBoardView("ledger");
  }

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
    nav.backToBoard();
  }

  function openTrackStale() {
    setTrackWatchKind("stale");
    setTrackWatchPage(1);
    try {
      window.localStorage.setItem("wuliu-track-kind-v1", "stale");
    } catch {
      /* ignore */
    }
    nav.selectBoardView("trackWatch", { top: true });
  }

  const view = nav.detailOpen ? null : nav.boardView;
  const viewName = BOARD_VIEW_LABEL[nav.boardView];

  /** 去过的页面留在后台（v3.4.0），回来还是离开时的样子；眼前的那页才照常画。 */
  function page(id: BoardViewId | "detail", content: () => ReactNode): ReactNode {
    const k = nav.kept.find((p) => p.id === id);
    if (!k) return null;
    const active = id === (view ?? "detail");
    return (
      <KeepPage key={k.key} active={active} name={id === "detail" ? "运单详情" : BOARD_VIEW_LABEL[id]}>
        {active ? content() : null}
      </KeepPage>
    );
  }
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

  // 勾选条停在页头下面；页头多出一条提示时会变高
  const mainArea = usePageTop(".app-main-top");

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
        me={me}
        onCheckStatus={async () => {
          if (await data.recheckHealth()) await data.refreshAll().catch(() => {});
        }}
        mobileOpen={nav.navOpen}
        onCloseMobile={() => nav.setNavOpen(false)}
        collapsed={nav.sidebarCollapsed}
        onToggleCollapse={nav.toggleSidebar}
      />
      <div className="app-main" ref={mainArea} data-detail-open={nav.detailOpen ? "true" : undefined}>
        <header className="app-main-top stitch-main-top">
          <StalePageBar />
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
            onBack={nav.historyBack}
            onForward={nav.historyForward}
          />
          {page("home", () => (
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
              onOpenMail={toMail}
            />
          ))}
        </header>

        <main className="app-main-body" id="board-main">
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
                nav.openDetail(pageId, { replace: true });
              }}
              onClose={() => setSearchCtx(null)}
            />
          ) : null}
          {page("detail", () => (
            <DetailView.View
              detailId={nav.detailId!}
              shipments={shipments}
              data={data}
              actions={actions}
              onOpen={openShipment}
              onRenamed={(from, to) => {
                nav.renameDetail(from, to);
                setSearchCtx((c) => c && { ...c, ids: c.ids.map((x) => (x === from ? to : x)) });
              }}
              onBack={backFromDetail}
              backLabel={`返回${viewName}`}
              backHint={`回到${viewName}，还是离开时的样子`}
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
          ))}

          {page("home", () => (
            <>
            <HomeToday
              apiOnline={apiOnline}
              tasks={tasks}
              shipments={shipments}
              receive={receive}
              notify={actions.notify}
              onOpenView={nav.selectBoardView}
              onOpenShipment={openOrder}
              onOpenMail={toMail}
              onOpenUncategorized={openUncategorized}
              onOrdersChanged={refreshOrders}
              onTasksChanged={data.refreshTasks}
            />
            <HomeFlowPanel>
            <HomeFlowBoard
              shipments={shipments}
              categories={categoryList.data?.categories}
              counts={navCounts}
              apiOnline={apiOnline}
              onOpenView={nav.selectBoardView}
              onOpenTrackStale={openTrackStale}
              onOpenShipment={(pageId) => openShipment(pageId)}
              tasks={tasks}
              reviewItems={reviewItems}
              receive={receive}
              onOpenMap={(packageId) => {
                if (packageId) presetMapPackage(packageId);
                nav.selectBoardView("transitMap");
              }}
            />
            </HomeFlowPanel>
            <PinnedAnalyses onOpen={() => nav.selectBoardView("aiAnalysis")} />
            </>
          ))}
          {page("stock", () => <StockPage.View apiOnline={apiOnline} notify={actions.notify} onOrdersChanged={refreshOrders} onOpenShipment={openOrder} onOpenUncategorized={openUncategorized} canDelete={(id) => shipments.some((s) => s.serverOrderId === id)} renderDelete={(p) => <StockDelete.View key={p.unit.id} {...p} shipments={shipments} onDelete={actions.deleteShipments} notify={actions.notify} />} />)}
          {page("sales", () => <SalesPage.View importButton={<SalesImportButton />} apiOnline={apiOnline} notify={actions.notify} onOrdersChanged={refreshOrders} onOpenShipment={openOrder} />)}

          {page("aiAssistant", () => (
            <AiAssistantPage.View
              onOpenShipment={(packageId) => {
                const hit = shipments.find((x) => x.serverPackageId === packageId);
                if (hit) openShipment(hit.pageId || hit.id);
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
          ))}

          {page("aiAnalysis", () => (
            <AiAnalysisPage.View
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
            />
          ))}

          {page("tasks", () => (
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
              onOpenShipment={(pageId) => openShipment(pageId)}
              onOpenMail={toMail}
            />
          ))}

          {page("mail", () => (
            <MailInbox.View
              apiOnline={apiOnline}
              orders={serverOrders}
              notify={actions.notify}
              onOpenOrder={openOrder}
              onOpenReview={(reviewItemId) => {
                setFocusReviewId(reviewItemId);
                nav.selectBoardView("review");
              }}
              onChanged={(orderIds) => Promise.all([data.refreshAfterReview({ ordersUnchanged: true }), data.patchOrders(orderIds)])}
              onSynced={data.refreshAll}
              onOpenSettings={() => {
                presetSettingsSection("intake");
                nav.selectBoardView("settings");
              }}
            />
          ))}

          {page("review", () => (
            <ReviewQueue.View
              items={reviewItems}
              apiOnline={apiOnline}
              onChanged={data.refreshAfterReview}
              focusReviewId={focusReviewId}
              onFocusHandled={() => setFocusReviewId(null)}
              notify={actions.notify}
              onOpenOrder={({ orderId, packageId }) => {
                const pageId = packageId
                  ? `server-${orderId}-${packageId}`
                  : shipments.find((s) => s.serverOrderId === orderId)?.pageId;
                if (pageId) openShipment(pageId);
              }}
              onOpenMail={toMail}
            />
          ))}

          {page("trackWatch", () => (
            <TrackWatchBoard.View
              shipments={shipments}
              receive={receive}
              apiOnline={apiOnline}
              onSelect={openShipment}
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
            />
          ))}

          {page("calendar", () => (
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
          ))}

          {page("ledger", () => (
            <LedgerPage.View
              shipments={shipments}
              view={ledger}
              apiOnline={apiOnline}
              loadError={loadError}
              actions={actions}
              onOpen={openShipment}
              onOpenView={nav.selectBoardView}
              onOpenOrder={openOrder}
              onSynced={data.refreshAll}
            />
          ))}

          {page("recent", () => (
            <RecentUpdates.View
              items={recentItems}
              apiOnline={apiOnline}
              onSelect={openShipment}
              onOpenView={nav.selectBoardView}
            />
          ))}

          {page("tools", () => (
            <ToolsPage.View
              apiOnline={apiOnline}
              orders={serverOrders}
              shipments={shipments}
              preferredOrderId={toolsOrderId}
              data={data}
              actions={actions}
              reviewItems={reviewItems}
              onOpenOrder={openOrder}
              onOpenReview={(reviewItemId) => {
                if (reviewItemId) setFocusReviewId(reviewItemId);
                nav.selectBoardView("review");
              }}
              onOpenSettings={() => {
                presetSettingsSection("intake");
                nav.selectBoardView("settings");
              }}
            />
          ))}

          {page("providers", () => <ProvidersPage.View apiOnline={apiOnline} />)}

          {page("forwarding", () => (
            <ForwardingPage.View
              shipments={shipments}
              orders={serverOrders}
              apiOnline={apiOnline}
              onOpenShipment={(pageId) => openShipment(pageId)}
              onOpenTools={() => nav.selectBoardView("tools")}
              onPolled={data.refreshAll}
              actions={actions}
              onOpenWarehouses={() => nav.selectBoardView("warehouses")}
            />
          ))}

          {page("warehouses", () => (
            <WarehousesPage.View
              shipments={shipments}
              apiOnline={apiOnline}
              onOpenShipment={(pageId) => openShipment(pageId)}
              onOpenForwarding={() => nav.selectBoardView("forwarding")}
              onChanged={data.refreshAll}
              notify={actions.notify}
            />
          ))}

          {page("transitMap", () => (
            <TransitMapPage.View
              apiOnline={apiOnline}
              shipments={shipments}
              onOpenShipment={(pageId) => openShipment(pageId)}
            />
          ))}

          {page("estimator", () => (
            <EstimatorPage.View
              apiOnline={apiOnline}
              shipments={shipments}
              onOrdersChanged={data.refreshOrders}
              onOpenCalendar={() => nav.selectBoardView("calendar")}
            />
          ))}

          {page("fx", () => (
            <FxPage.View
              apiOnline={apiOnline}
              orders={serverOrders}
              onOrdersChanged={data.refreshOrders}
              onCreateOrder={actions.createOrder}
              onOpenBill={() => nav.selectBoardView("bill")}
            />
          ))}

          {page("bill", () => (
            <BillPage.View
              apiOnline={apiOnline}
              onOpenFx={() => nav.selectBoardView("fx")}
              onOpenOrder={(orderId) => {
                const hit = shipments.find((s) => s.serverOrderId === orderId);
                if (hit) openShipment(hit.pageId || hit.id);
              }}
            />
          ))}

          {page("settings", () => (
            <SettingsPage.View
              settings={settings}
              loadError={apiOnline ? settingsError : "服务端离线"}
              onSettings={setSettings}
              onOpenProviders={() => nav.selectBoardView("providers")}
              onOpenWizard={() => setWizardOpen(true)}
              onOpenTools={() => nav.selectBoardView("tools")}
              onOpenUncategorized={openUncategorized}
              onRestoreDeleted={(ids) =>
                actions.restoreDeleted(ids, (orderId, packageId) =>
                  openShipment(`server-${orderId}-${packageId || `${orderId}-none`}`),
                )
              }
              onNotify={(text, tone) => actions.notify(text, tone)}
              onOrdersChanged={() => data.refreshAll().catch(() => {})}
            />
          ))}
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
