import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { popLeft } from "../lib/popLeft.ts";

export type MoreMenuItem = {
  label: string;
  icon?: MenuIconName;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** 在这一项前画一条分隔线 */
  separated?: boolean;
};

/**
 * v2.31.0 「⋯」更多菜单（我的转运每行、运单详情右上角）。
 * 点外面 / Esc 关闭；↑↓ 在项之间移动；打开时焦点到第一项。
 * 右边和按钮对齐；按钮在屏幕左边、这样放会伸到屏幕外时，往里挪。
 */
export function MoreMenu({ label, items, className }: { label: string; items: MoreMenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState<number | null>(null);
  const menuId = useId();
  useLayoutEffect(() => {
    const box = wrap.current;
    if (!open || !box || !list.current) return;
    const area = { left: box.closest("main")?.getBoundingClientRect().left ?? 0, right: document.documentElement.clientWidth };
    setLeft(popLeft(box.getBoundingClientRect(), list.current.offsetWidth, area));
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const first = wrap.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    first?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') || [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length];
    next?.focus();
  };
  return (
    <div className={`more-menu ${className || ""}`} ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="more-menu-btn"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open ? (
        <div ref={list} className="more-menu-list" role="menu" id={menuId} aria-label={label} onKeyDown={move} style={left == null ? undefined : { left, right: "auto" }}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className="more-menu-item"
              data-danger={it.danger || undefined}
              data-sep={it.separated || undefined}
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              <span className="more-menu-icon" aria-hidden="true">
                {it.icon ? <MenuIcon name={it.icon} /> : null}
              </span>
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const PATHS = {
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  edit: "M4 20h4L19 9l-4-4L4 16v4Z M13.5 6.5l4 4",
  copy: "M9 9h10v11H9z M5 15V4h10",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3",
  check: "M4 12.5l5 5L20 6.5",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
} as const;
export type MenuIconName = keyof typeof PATHS;

export function MenuIcon({ name }: { name: MenuIconName }): ReactNode {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}
