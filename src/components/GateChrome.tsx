import type { ReactNode } from "react";
import { version as appVersion } from "../../package.json";
import { ThemePicker } from "./ThemePicker.tsx";

/** Truck mark matching board sidebar / Stitch shell-free gates. */
function GateMark() {
  return (
    <span className="gate-brand-mark" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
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
  );
}

/**
 * Shell-free chrome for 登录 / 恢复 / (optional) 首次向导 full-page gates.
 * Matches Stitch _15–_17: brand + version left, 配色 right, centered card, footer.
 */
export function GateChrome({
  children,
  footer,
  cardClassName = "",
  wide = false,
}: {
  children: ReactNode;
  footer?: ReactNode;
  cardClassName?: string;
  /** Recovery card is slightly wider than login. */
  wide?: boolean;
}) {
  return (
    <div className="gate-shell">
      <header className="gate-topbar">
        <div className="gate-brand">
          <GateMark />
          <span className="gate-brand-name">物流进度</span>
          <span className="gate-brand-version mono-track">v{appVersion}</span>
        </div>
        <div className="gate-theme">
          <ThemePicker compact showHeading={false} variant="menu" />
        </div>
      </header>
      <main className="gate-main" id="board-main">
        <section
          className={`gate-card${wide ? " gate-card-wide" : ""}${cardClassName ? ` ${cardClassName}` : ""}`}
        >
          {children}
        </section>
      </main>
      <footer className="gate-footer">
        {footer ?? (
          <p>
            物流进度 v{appVersion} · 本地工作台数据保存在本机服务端
          </p>
        )}
      </footer>
    </div>
  );
}
