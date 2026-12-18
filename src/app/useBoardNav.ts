/**
 * Board navigation: current view + back/forward history, the sidebar, the
 * detail page (hash route) and the 「/」 / 「f」 search shortcut.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  readBoardView,
  writeBoardView,
  type BoardViewId,
} from "../lib/boardNav.ts";
import {
  closeDetailPage,
  openDetailPage,
  readDetailPageId,
} from "../lib/detailNav.ts";
import {
  canGoBack,
  canGoForward,
  createViewHistory,
  currentView,
  goBack,
  goForward,
  pushView,
  type ViewHistory,
} from "../lib/viewHistory.ts";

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

export function useBoardNav() {
  const [viewHistory, setViewHistory] = useState<ViewHistory<BoardViewId>>(
    () => createViewHistory(readBoardView()),
  );
  const boardView = currentView(viewHistory);
  const [navOpen, setNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [detailId, setDetailId] = useState<string | null>(readDetailPageId);
  const detailOpen = Boolean(detailId);

  const selectBoardView = useCallback((view: BoardViewId) => {
    if (readDetailPageId()) closeDetailPage();
    setDetailId(null);
    setViewHistory((prev) => {
      const next = pushView(prev, view);
      writeBoardView(view);
      return next;
    });
    setNavOpen(false);
  }, []);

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

  const historyBack = useCallback(() => {
    setViewHistory((prev) => {
      if (!canGoBack(prev)) return prev;
      const next = goBack(prev);
      writeBoardView(currentView(next));
      return next;
    });
  }, []);

  const historyForward = useCallback(() => {
    setViewHistory((prev) => {
      if (!canGoForward(prev)) return prev;
      const next = goForward(prev);
      writeBoardView(currentView(next));
      return next;
    });
  }, []);

  const openDetail = useCallback((pageId: string) => {
    openDetailPage(pageId);
    setDetailId(readDetailPageId() ?? pageId);
  }, []);

  const backToBoard = useCallback(() => {
    closeDetailPage();
    setDetailId(null);
  }, []);

  useEffect(() => {
    const onHash = () => setDetailId(readDetailPageId());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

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
    canBack: detailOpen || canGoBack(viewHistory),
    canForward: !detailOpen && canGoForward(viewHistory),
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
    backToBoard,
  };
}

export type BoardNav = ReturnType<typeof useBoardNav>;
