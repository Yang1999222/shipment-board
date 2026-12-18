import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ThemePicker } from "./ThemePicker.tsx";

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Stitch top chrome: collapse · back/forward · title · search · 配色 */
export function BoardTopBar({
  title,
  sidebarCollapsed,
  onToggleSidebar,
  onSearch,
  search,
  canBack,
  canForward,
  onBack,
  onForward,
  extra,
}: {
  title: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSearch: (query?: string) => void;
  /** v2.25.0 全局搜索（GlobalSearch）；不给就用原来的「回车去清单搜」 */
  search?: ReactNode;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  /** 配色左边的按钮：v2.57.0 世界时间、v2.55.0「AI 助手」 */
  extra?: ReactNode;
}) {
  const [themeOpen, setThemeOpen] = useState(false);
  const [query, setQuery] = useState("");
  const panelId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!themeOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setThemeOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setThemeOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [themeOpen]);

  function submitSearch(e: FormEvent) {
    e.preventDefault();
    onSearch(query.trim() || undefined);
  }

  return (
    <div className="board-topbar stitch-topbar" role="banner" aria-label="看板顶栏">
      <div className="board-topbar-left">
        <div className="board-topbar-group">
          <button
            type="button"
            className="board-topbar-btn"
            aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
            aria-expanded={!sidebarCollapsed}
            aria-controls="board-sidebar"
            title={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
            onClick={onToggleSidebar}
          >
            <Svg>
              <rect x="3" y="4" width="14" height="12" rx="2.5" />
              <path d="M8 4v12" />
            </Svg>
          </button>
          <button
            type="button"
            className="board-topbar-btn"
            aria-label="后退"
            title="后退"
            disabled={!canBack}
            onClick={onBack}
          >
            <Svg>
              <path d="M16 10H4M9 5l-5 5 5 5" />
            </Svg>
          </button>
          <button
            type="button"
            className="board-topbar-btn"
            aria-label="前进"
            title="前进"
            disabled={!canForward}
            onClick={onForward}
          >
            <Svg>
              <path d="M4 10h12M11 5l5 5-5 5" />
            </Svg>
          </button>
        </div>
        <span className="board-topbar-divider" aria-hidden="true" />
        <h1 className="board-topbar-title">{title}</h1>
      </div>

      <div className="board-topbar-right">
        {search ?? (
        <form className="board-topbar-search" onSubmit={submitSearch} role="search">
          <span className="board-topbar-search-icon" aria-hidden="true">
            <Svg>
              <circle cx="9" cy="9" r="5" />
              <path d="M13 13l3.5 3.5" />
            </Svg>
          </span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索商品名、单号、承运商…"
            aria-label="搜索商品名、单号、承运商"
          />
        </form>
        )}
        {extra}
        <div className="board-topbar-theme" ref={wrapRef}>
          <button
            type="button"
            className="board-topbar-theme-chip"
            aria-label="配色"
            aria-expanded={themeOpen}
            aria-controls={panelId}
            title="配色"
            onClick={() => setThemeOpen((v) => !v)}
          >
            <Svg>
              <circle cx="10" cy="10" r="6.5" />
              <path d="M10 3.5a6.5 6.5 0 0 1 0 13" />
              <circle cx="10" cy="7" r="1.1" fill="currentColor" stroke="none" />
              <circle cx="13" cy="10" r="1.1" fill="currentColor" stroke="none" />
              <circle cx="10" cy="13" r="1.1" fill="currentColor" stroke="none" />
            </Svg>
            配色
          </button>
          {themeOpen ? (
            <div
              id={panelId}
              className="board-topbar-theme-panel"
              role="dialog"
              aria-label="界面配色"
            >
              <ThemePicker compact showHeading />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
