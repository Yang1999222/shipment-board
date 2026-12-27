/**
 * Board navigation: current view + back/forward history, the sidebar, the
 * detail page (hash route) and the 「/」 / 「f」 search shortcut.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { readBoardView, writeBoardView, type BoardViewId } from "../lib/boardNav.ts";
import { keepPages, nextPlace, readPlace, renameKept, sameSpot, spotKey, type KeptPage, type Place, type Spot } from "../lib/boardPlace.ts";
import { placeUrl, readDetailPageId } from "../lib/detailNav.ts";
import { takeFreshPage } from "../lib/freshPage.ts";
import { shanghaiDateKey } from "../lib/tasksApi.ts";

const SIDEBAR_COLLAPSE_KEY = "wuliu-sidebar-collapsed-v1";

function readSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    /* ignore */
  }
}

type NavState = { place: Place; max: number; kept: KeptPage[] };
const today = () => shanghaiDateKey(Date.now());

/** 打开看板（或刷新）时在哪一处。 */
function firstState(): NavState {
  const detailId = readDetailPageId();
  const saved = readPlace(window.history.state);
  const here = saved && saved.detailId === detailId ? saved : null;
  const place = here ?? { view: readBoardView(), detailId, idx: 0, prev: null };
  return { place, max: here ? Math.max(here.idx, readReload().max) : 0, kept: keepPages([], place, today()) };
}

const RELOAD_KEY = "wuliu-reload-scroll-v1";
/** 刷新前在哪一处、滚到哪、后面还有没有能「前进」的。 */
function readReload(): { spot: string; y: number; max: number } {
  try {
    const r = JSON.parse(sessionStorage.getItem(RELOAD_KEY) || "{}") as { spot?: string; y?: number; max?: number };
    return { spot: String(r.spot ?? ""), y: Number(r.y) || 0, max: Number(r.max) || 0 };
  } catch {
    return { spot: "", y: 0, max: 0 };
  }
}

/** 滚到上次的位置。内容还没画完、不够高时等它长高，最多 2.5 秒；用户自己动了就不管了。 */
function restoreScroll(y: number): () => void {
  const reach = () => {
    window.scrollTo({ top: y, behavior: "instant" });
    return Math.abs(window.scrollY - y) < 2;
  };
  if (reach() || typeof ResizeObserver === "undefined") return () => {};
  const grow = new ResizeObserver(() => reach() && stop());
  const timer = window.setTimeout(() => stop(), 2500);
  const by = ["wheel", "touchstart", "keydown", "mousedown"] as const;
  const stop = () => {
    grow.disconnect();
    window.clearTimeout(timer);
    for (const e of by) window.removeEventListener(e, stop);
  };
  for (const e of by) window.addEventListener(e, stop, { passive: true });
  grow.observe(document.body);
  return stop;
}

export function useBoardNav() {
  const [nav, setNav] = useState<NavState>(firstState);
  const now = useRef(nav);
  const scrolls = useRef(new Map<string, number>());
  const { place, max, kept } = nav;
  const boardView = place.view;
  const detailId = place.detailId;
  const detailOpen = Boolean(detailId);
  const [navOpen, setNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);

  const show = useCallback((next: Place, nextMax: number, fresh: boolean) => {
    const kept = keepPages(now.current.kept, next, today(), fresh);
    now.current = { place: next, max: nextMax, kept };
    writeBoardView(next.view);
    setNav(now.current);
  }, []);

  /** 去一处：记下现在滚到哪，写一条浏览器历史。top = 从顶上看起，不回到上次的位置。 */
  const go = useCallback(
    (to: Spot, { replace = false, top = false } = {}) => {
      const { place: cur, max: curMax } = now.current;
      const fresh = !to.detailId && takeFreshPage(to.view);
      const same = sameSpot(cur, to);
      if (same && !fresh) return;
      scrolls.current.set(spotKey(cur), window.scrollY);
      if (fresh || top) scrolls.current.delete(spotKey(to));
      if (same) {
        show(cur, curMax, true);
        window.scrollTo({ top: 0, behavior: "instant" });
        return;
      }
      const next = replace ? { ...cur, ...to } : nextPlace(cur, to);
      window.history[replace ? "replaceState" : "pushState"]({ board: next }, "", placeUrl(to.detailId));
      show(next, replace ? curMax : next.idx, fresh);
    },
    [show],
  );

  const selectBoardView = useCallback(
    (view: BoardViewId, opts?: { top?: boolean }) => {
      go({ view, detailId: null }, opts);
      setNavOpen(false);
    },
    [go],
  );

  // 浏览器的后退 / 前进、鼠标侧键、手机返回手势、手改地址都到这里。
  useEffect(() => {
    window.history.replaceState({ board: now.current.place }, "");
    window.history.scrollRestoration = "manual";
    const onPop = () => {
      const { place: cur, max: curMax } = now.current;
      scrolls.current.set(spotKey(cur), window.scrollY);
      const saved = readPlace(window.history.state);
      const next = saved ?? nextPlace(cur, { view: cur.view, detailId: readDetailPageId() });
      if (!saved) window.history.replaceState({ board: next }, "");
      show(next, saved ? Math.max(curMax, next.idx) : next.idx, false);
    };
    // 刷新页面后回到刷新前的位置
    const onHide = () =>
      sessionStorage.setItem(RELOAD_KEY, JSON.stringify({ spot: spotKey(now.current.place), y: window.scrollY, max: now.current.max }));
    const saved = readReload();
    sessionStorage.removeItem(RELOAD_KEY);
    const undo = restoreScroll(saved.spot === spotKey(now.current.place) ? saved.y : 0);
    window.addEventListener("popstate", onPop);
    window.addEventListener("pagehide", onHide);
    return () => {
      undo();
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("pagehide", onHide);
    };
  }, [show]);

  // 换到另一处以后，回到上次离开时的位置；第一次去的从顶上开始。
  const spot = spotKey(place);
  const shownSpot = useRef(spot);
  useLayoutEffect(() => {
    if (shownSpot.current === spot) return;
    shownSpot.current = spot;
    return restoreScroll(scrolls.current.get(spot) ?? 0);
  }, [spot]);

  const toggleSidebar = useCallback(() => {
    // Mobile: open/close drawer. Desktop: collapse/expand sticky sidebar.
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches) {
      setNavOpen((v) => !v);
      return;
    }
    setSidebarCollapsed((v) => {
      const next = !v;
      writeSidebarCollapsed(next);
      return next;
    });
  }, []);

  const focusBoardSearch = useCallback(() => {
    selectBoardView("ledger");
    window.setTimeout(() => {
      const el = document.getElementById("board-search-input");
      if (el instanceof HTMLInputElement) {
        el.focus();
        el.select();
      }
    }, 0);
  }, [selectBoardView]);

  /** 详情直接打开（没有上一处）时，后退 = 关掉详情。 */
  const historyBack = useCallback(() => {
    const cur = now.current.place;
    if (cur.idx > 0) window.history.back();
    else if (cur.detailId) go({ view: cur.view, detailId: null }, { replace: true });
  }, [go]);

  const historyForward = useCallback(() => {
    if (now.current.place.idx < now.current.max) window.history.forward();
  }, []);

  /** replace = 在搜索结果里翻上一条 / 下一条，不多记历史 */
  const openDetail = useCallback(
    (pageId: string, opts?: { replace?: boolean }) => {
      const id = pageId.trim();
      if (id) go({ view: now.current.place.view, detailId: id }, opts);
    },
    [go],
  );

  /** 正在看的这一单换了编号：网址和历史里的这一条跟着改，页面、滚动位置、从哪里来的都不动。 */
  const renameDetail = useCallback((from: string, to: string) => {
    const { place: cur, max: curMax, kept: pages } = now.current;
    if (cur.detailId !== from || from === to) return;
    const next = { ...cur, detailId: to };
    scrolls.current.set(spotKey(next), window.scrollY);
    window.history.replaceState({ board: next }, "", placeUrl(to));
    now.current = { place: next, max: curMax, kept: renameKept(pages, from, to) };
    setNav(now.current);
  }, []);

  /** 「返回」：从哪一页点进来的就回哪一页 */
  const backToBoard = useCallback(() => {
    const { view, prev } = now.current.place;
    if (prev && !prev.detailId && prev.view === view) window.history.back();
    else go({ view, detailId: null });
  }, [go]);

  // 「/」 or 「f」 outside a text field jumps to the ledger search box.
  const focusRef = useRef(focusBoardSearch);
  useEffect(() => {
    focusRef.current = focusBoardSearch;
  }, [focusBoardSearch]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (target?.isContentEditable) return;
      if (e.key === "/" || (e.key === "f" && !e.shiftKey)) {
        e.preventDefault();
        focusRef.current();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return {
    boardView,
    selectBoardView,
    kept,
    canBack: detailOpen || place.idx > 0,
    canForward: place.idx < max,
    historyBack,
    historyForward,
    navOpen,
    setNavOpen,
    sidebarCollapsed,
    toggleSidebar,
    focusBoardSearch,
    detailId,
    detailOpen,
    openDetail,
    renameDetail,
    backToBoard,
  };
}

export type BoardNav = ReturnType<typeof useBoardNav>;
