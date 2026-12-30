import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  SIDEBAR_GROUPS,
  SIDEBAR_TEMPLATE,
  getNavItem,
  canOpenView,
  groupItemsWithoutPinned,
  isGroupOpen,
  readPinnedViews,
  readSectionOpenState,
  togglePinnedView,
  writePinnedViews,
  writeSectionOpenState,
  type BoardViewId,
  type SectionOpenState,
} from "../lib/boardNav.ts";
import {
  avatarGlyph,
  readDisplayName,
  writeDisplayName,
} from "../lib/boardProfile.ts";
import { fetchMe, renameMe } from "../lib/membersApi.ts";
import { version as appVersion } from "../../package.json";

function NavIcon({ id }: { id: BoardViewId }) {
  const common = {
    viewBox: "0 0 20 20",
    width: 16,
    height: 16,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
  switch (id) {
    case "home":
      return (
        <svg {...common}>
          <rect x="3.2" y="3.2" width="5.2" height="5.2" rx="1.2" />
          <rect x="11.6" y="3.2" width="5.2" height="5.2" rx="1.2" />
          <rect x="3.2" y="11.6" width="5.2" height="5.2" rx="1.2" />
          <rect x="11.6" y="11.6" width="5.2" height="5.2" rx="1.2" />
          <path d="M8.4 5.8h3.2M5.8 8.4v3.2M14.2 8.4v3.2M8.4 14.2h3.2" />
        </svg>
      );
    case "tasks":
      return (
        <svg {...common}>
          <path d="M4 5.5h12M4 10h12M4 14.5h8" />
        </svg>
      );
    case "mail":
      return (
        <svg {...common}>
          <rect x="2.8" y="4.6" width="14.4" height="10.8" rx="2" />
          <path d="M3.4 6.2 10 11l6.6-4.8" />
        </svg>
      );
    case "review":
      return (
        <svg {...common}>
          <circle cx="9" cy="9" r="5.2" />
          <path d="M13.2 13.2 17 17" />
        </svg>
      );
    case "trackWatch":
      return (
        <svg {...common}>
          <path d="M3.5 10h3l2-4.5 3 9 2-4.5h3" />
        </svg>
      );
    case "calendar":
      return (
        <svg {...common}>
          <rect x="3.2" y="4.2" width="13.6" height="12.6" rx="2" />
          <path d="M3.2 8h13.6M7 2.8v2.8M13 2.8v2.8M6.5 11h1.5M9.3 11h1.5M12 11h1.5M6.5 13.8h1.5M9.3 13.8h1.5" />
        </svg>
      );
    case "stock":
      return (
        <svg {...common}>
          <path d="M10 2.8 16.8 6v8L10 17.2 3.2 14V6z" />
          <path d="M3.2 6 10 9.2 16.8 6M10 9.2v8" />
        </svg>
      );
    case "sales":
      return (
        <svg {...common}>
          <path d="M3 3.5h6.2l7.6 7.6-5.7 5.7L3.5 9.2z" />
          <circle cx="6.8" cy="7" r="1" />
        </svg>
      );
    case "ledger":
      return (
        <svg {...common}>
          <rect x="3.5" y="3.5" width="13" height="13" rx="2" />
          <path d="M7 7.5h6M7 10h6M7 12.5h4" />
        </svg>
      );
    case "aiAssistant":
      return (
        <svg {...common}>
          <rect x="4" y="6" width="12" height="9.5" rx="2.5" />
          <path d="M10 3.2V6M7.6 10.2h.01M12.4 10.2h.01M8 13h4M2.6 10v2.4M17.4 10v2.4" />
        </svg>
      );
    case "aiAnalysis":
      return (
        <svg {...common}>
          <path d="M10 3.2l1.4 3.6 3.6 1.4-3.6 1.4L10 13.2l-1.4-3.6L5 8.2l3.6-1.4z" />
          <path d="M15 12.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" />
        </svg>
      );
    case "recent":
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="6.2" />
          <path d="M10 6.5V10l2.5 1.8" />
        </svg>
      );
    case "tools":
      return (
        <svg {...common}>
          <path d="M12.5 4.2 15.8 7.5 8.2 15H5v-3.2z" />
          <path d="M10.8 5.9 14.1 9.2" />
        </svg>
      );
    case "providers":
      return (
        <svg {...common}>
          <path d="M2.5 6.5h9v6.5h-9z" />
          <path d="M11.5 9h3l2 2.2V13h-5" />
          <circle cx="5.5" cy="14.2" r="1.3" />
          <circle cx="13.8" cy="14.2" r="1.3" />
        </svg>
      );
    case "transitMap":
      return (
        <svg {...common}>
          <path d="M2.5 5.5 7 3.5l6 2 4.5-2v11l-4.5 2-6-2-4.5 2z" />
          <path d="M7 3.5v11M13 5.5v11" />
        </svg>
      );
    case "estimator":
      return (
        <svg {...common}>
          <path d="M3 6.5 9.5 3.5 16 6.5v7L9.5 16.5 3 13.5z" />
          <circle cx="14.5" cy="14.5" r="3.2" />
          <path d="M14.5 12.9v1.8l1.1.8" />
        </svg>
      );
    case "warehouses":
      return (
        <svg {...common}>
          <path d="M2.8 8 10 3.5 17.2 8v8.5H2.8z" />
          <path d="M6 16.5v-6h8v6M6 13h8" />
        </svg>
      );
    case "forwarding":
      return (
        <svg {...common}>
          <path d="M10 2.8 16.5 6.4v7.2L10 17.2 3.5 13.6V6.4z" />
          <path d="M3.5 6.4 10 10l6.5-3.6M10 10v7.2M6.8 4.6l6.5 3.6" />
        </svg>
      );
    case "bill":
      return (
        <svg {...common}>
          <path d="M5 2.8h10v14.4l-2-1.2-1.6 1.2-1.4-1.2-1.4 1.2L7 16l-2 1.2z" />
          <path d="M7.5 7h5M7.5 10h5M7.5 13h3" />
        </svg>
      );
    case "fx":
      return (
        <svg {...common}>
          <path d="M4 7h11l-3-3" />
          <path d="M16 13H5l3 3" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="2.4" />
          <path d="M10 3.2v2M10 14.8v2M3.2 10h2M14.8 10h2M5.2 5.2l1.4 1.4M13.4 13.4l1.4 1.4M5.2 14.8l1.4-1.4M13.4 6.6l1.4-1.4" />
        </svg>
      );
  }
}

/** 手机宽度（≤ 900px）侧栏是抽屉，不用图标栏。 */
const NARROW = "(max-width: 900px)";
function subscribeNarrow(cb: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(NARROW);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
function isNarrow() {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(NARROW).matches);
}

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <path d="M8 2.2 9.6 6H13l-2.8 2.2L11.4 13 8 10.7 4.6 13l1.2-4.8L3 6h3.4z" />
    </svg>
  );
}

export function BoardSidebar({
  active,
  onSelect,
  counts,
  sourceName,
  apiOnline = false,
  onCheckStatus,
  mobileOpen,
  onCloseMobile,
  collapsed: collapsedPref = false,
  onToggleCollapse,
}: {
  active: BoardViewId;
  onSelect: (id: BoardViewId) => void;
  counts: Partial<Record<BoardViewId, number>>;
  sourceName: string;
  apiOnline?: boolean;
  onCheckStatus?: () => void | Promise<void>;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  /** v2.41.0 桌面上收成 60px 图标栏 */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const collapsed = collapsedPref && !narrow;
  // 收起时悬停 / 键盘聚焦入口，在右边弹出名字和计数（fixed 定位，不被滚动区裁掉）
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const showTip = (el: HTMLElement, text: string) => {
    if (!collapsed) return;
    const r = el.getBoundingClientRect();
    setTip({ text, top: r.top + r.height / 2, left: r.right + 8 });
  };
  const hideTip = () => setTip(null);
  const [pins, setPins] = useState<BoardViewId[]>(() => readPinnedViews());
  const [openSections, setOpenSections] = useState<SectionOpenState>(() =>
    readSectionOpenState(),
  );
  const [displayName, setDisplayName] = useState(() => readDisplayName());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(() => readDisplayName());
  // Who is signed in (v1.7.0/v1.7.1): a 成员's name lives on the server; the shared
  // access password is 「管理员」, the same name the audit log shows.
  const [who, setWho] = useState<"local" | "admin" | "member">("local");
  const isMember = who === "member";
  const [nameError, setNameError] = useState("");
  const glyph = avatarGlyph(displayName);

  useEffect(() => {
    if (!apiOnline) return;
    let live = true;
    void fetchMe().then((me) => {
      if (!live || !me || me.kind === "local") return;
      setWho(me.kind);
      setDisplayName(me.name);
      setNameDraft(me.name);
    });
    return () => {
      live = false;
    };
  }, [apiOnline]);

  const saveName = () => {
    if (who === "admin") return;
    if (!isMember) {
      writeDisplayName(nameDraft);
      setDisplayName(readDisplayName());
      setNameDraft(readDisplayName());
      return;
    }
    setNameError("");
    const next = nameDraft.trim();
    if (!next || next === displayName) {
      setNameDraft(displayName);
      return;
    }
    void renameMe(next).then((r) => {
      if (r.ok) {
        setDisplayName(r.user.name);
        setNameDraft(r.user.name);
      } else {
        setNameDraft(displayName);
        setNameError(r.message);
      }
    });
  };

  const pinnedItems = useMemo(
    () => pins.filter((id) => canOpenView(id, isMember)).map((id) => getNavItem(id)),
    [pins, isMember],
  );

  function toggleSection(id: string, openNow: boolean) {
    setOpenSections((prev) => {
      const next = { ...prev, [id]: !openNow };
      writeSectionOpenState(next);
      return next;
    });
  }

  function onTogglePin(id: BoardViewId) {
    setPins((prev) => {
      const next = togglePinnedView(prev, id);
      writePinnedViews(next);
      return next;
    });
  }

  function renderItem(
    item: { id: BoardViewId; label: string; hint: string },
    opts?: { showPin?: boolean },
  ) {
    const count = counts[item.id];
    const selected = active === item.id;
    const pinned = pins.includes(item.id);
    const tipText = typeof count === "number" && count > 0 ? `${item.label} (${count})` : item.label;
    return (
      <li key={item.id}>
        <div
          className="board-nav-row"
          data-selected={selected ? "true" : undefined}
        >
          <button
            type="button"
            className="board-nav-item"
            aria-current={selected ? "page" : undefined}
            aria-label={collapsed ? tipText : undefined}
            title={collapsed ? undefined : item.hint}
            onMouseEnter={(e) => showTip(e.currentTarget, tipText)}
            onMouseLeave={hideTip}
            onFocus={(e) => {
              if (e.currentTarget.matches(":focus-visible")) showTip(e.currentTarget, tipText);
            }}
            onBlur={hideTip}
            onClick={() => {
              hideTip();
              onSelect(item.id);
              onCloseMobile?.();
            }}
          >
            <span className="board-nav-icon">
              <NavIcon id={item.id} />
            </span>
            <span className="board-nav-text">
              <span className="board-nav-label">{item.label}</span>
              <span className="board-nav-hint">{item.hint}</span>
            </span>
            {typeof count === "number" && count > 0 ? (
              <span className="board-nav-count">{count}</span>
            ) : null}
          </button>
          {opts?.showPin !== false && !collapsed ? (
            <button
              type="button"
              className="board-nav-pin"
              aria-label={pinned ? `取消置顶 ${item.label}` : `置顶 ${item.label}`}
              aria-pressed={pinned}
              title={pinned ? "取消置顶" : "置顶"}
              onClick={() => onTogglePin(item.id)}
            >
              <PinIcon filled={pinned} />
            </button>
          ) : null}
        </div>
      </li>
    );
  }

  function renderSection(opts: {
    id: string;
    label: string;
    open: boolean;
    emptyText?: string;
    children: ReactNode;
    count?: number;
  }) {
    // 收起成图标栏时不分组折叠：全部图标排开，分组之间一条细线
    const open = collapsed || opts.open;
    return (
      <div
        key={opts.id}
        className="board-nav-group"
        data-kind={opts.id}
        data-open={open ? "true" : "false"}
      >
        {collapsed ? (
          <hr className="board-nav-rail-sep" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className="board-nav-group-toggle"
            aria-expanded={open}
            onClick={() => toggleSection(opts.id, open)}
          >
            <span className="board-nav-group-label">{opts.label}</span>
            {typeof opts.count === "number" ? (
              <span className="board-nav-group-count">{opts.count}</span>
            ) : null}
            <span className="board-nav-group-chevron" aria-hidden="true">
              ⌄
            </span>
          </button>
        )}
        {open ? (
          <ul className="board-nav-list">
            {opts.children}
            {!opts.children && opts.emptyText ? (
              <li className="board-nav-empty">{opts.emptyText}</li>
            ) : null}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <aside
      id="board-sidebar"
      className="board-sidebar"
      data-open={mobileOpen ? "true" : undefined}
      data-collapsed={collapsed ? "true" : undefined}
      aria-label="看板导航"
    >
      {tip && collapsed && typeof document !== "undefined"
        ? createPortal(
            <div className="board-nav-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}>
              {tip.text}
            </div>,
            document.body,
          )
        : null}
      <div className="board-sidebar-scroll">
        <div className="board-sidebar-brand">
          <span className="board-sidebar-mark" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="#fff"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 7h11v10H3z" />
              <path d="M14 10h4l3 3v4h-7" />
              <circle cx="7" cy="17.5" r="1.5" />
              <circle cx="17" cy="17.5" r="1.5" />
            </svg>
          </span>
          <div className="board-sidebar-brand-text">
            <p className="board-sidebar-product">
              {SIDEBAR_TEMPLATE.brand.product}
            </p>
            <p className="board-sidebar-version mono-track">v{appVersion}</p>
          </div>
          {onCloseMobile ? (
            <button
              type="button"
              className="board-sidebar-close"
              onClick={onCloseMobile}
              aria-label="关闭导航"
            >
              ×
            </button>
          ) : null}
        </div>

        {renderSection({
          id: "pinned",
          label: "置顶",
          open: openSections.pinned !== false,
          count: pinnedItems.length,
          emptyText: "还没有置顶项，点右侧星标添加。",
          children: pinnedItems.length
            ? pinnedItems.map((item) => renderItem(item, { showPin: true }))
            : null,
        })}

        {SIDEBAR_GROUPS.map((group) => {
          const ids = groupItemsWithoutPinned(group.items, pins).filter((id) => canOpenView(id, isMember));
          if (!ids.length) return null;
          return renderSection({
            id: group.id,
            label: group.label,
            open: isGroupOpen(group, openSections, active),
            count: ids.length,
            children: ids.map((id) => renderItem(getNavItem(id), { showPin: true })),
          });
        })}
      </div>

      <div className="board-sidebar-dock">
        {settingsOpen ? (
          <div
            className="board-sidebar-settings"
            role="region"
            aria-label="侧栏设置"
          >
            <label className="board-sidebar-name-field">
              <span>显示名</span>
              <input
                value={nameDraft}
                readOnly={who === "admin"}
                maxLength={24}
                autoComplete="nickname"
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={saveName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
              {who === "admin" ? (
                <small className="board-sidebar-name-hint">
                  用访问密码登录时显示「管理员」。想用自己的名字：在「设置 → 成员」给自己建一个管理员账号。
                </small>
              ) : null}
              {nameError ? <small className="form-msg-error">{nameError}</small> : null}
            </label>
            <p className="board-sidebar-source-line">{sourceName}</p>
            <button
              type="button"
              className="btn-ghost btn-sm"
              data-online={apiOnline ? "true" : "false"}
              onClick={() => void onCheckStatus?.()}
            >
              {apiOnline ? "刷新在线状态" : "重试连接"}
            </button>
          </div>
        ) : null}

        {onToggleCollapse ? (
          <button
            type="button"
            className="board-sidebar-collapse"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onMouseEnter={(e) => showTip(e.currentTarget, "展开侧栏")}
            onMouseLeave={hideTip}
            onClick={() => {
              hideTip();
              onToggleCollapse();
            }}
          >
            <span aria-hidden="true">{collapsed ? "»" : "«"}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="board-sidebar-profile stitch-profile"
          title="编辑显示名"
          onClick={() => {
            setNameDraft(displayName);
            setSettingsOpen((v) => !v);
          }}
        >
          <span className="board-sidebar-avatar" aria-hidden="true">
            {glyph}
          </span>
          <span className="board-sidebar-profile-copy">
            <span className="board-sidebar-username">{displayName}</span>
            <span className="board-sidebar-role">跨境采购工作台</span>
          </span>
        </button>
      </div>
    </aside>
  );
}
