import { useEffect, useId, useState } from "react";
import {
  THEME_OPTIONS,
  applyTheme,
  readThemePreference,
  resolveTheme,
  systemAppearanceCaption,
  systemPrefersDark,
  type ThemePreference,
} from "../lib/theme.ts";

const STITCH_LABEL: Record<Exclude<ThemePreference, "slate">, string> = {
  system: "跟随系统",
  sand: "经典青绿",
  ocean: "海洋蓝",
  bamboo: "潮感红白",
  ink: "石墨夜间",
};

export function ThemePicker({
  compact = false,
  showHeading = true,
  variant = "grid",
}: {
  /** Sidebar settings panel: denser stack, no outer chrome. */
  compact?: boolean;
  showHeading?: boolean;
  /** Gate pages (_15–_17): one menu control like the Stitch mock. */
  variant?: "grid" | "menu";
}) {
  const labelId = useId();
  const [preference, setPreference] = useState(() => readThemePreference());
  const [systemDark, setSystemDark] = useState(() => systemPrefersDark());
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    applyTheme(preference);
  }, [preference]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      setSystemDark(mq.matches);
      if (preference === "system") applyTheme("system");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [preference]);

  function select(next: Exclude<ThemePreference, "slate">) {
    setPreference(next);
    if (variant === "menu") setMenuOpen(false);
  }

  const resolved = resolveTheme(preference, systemDark);
  const statusCaption =
    preference === "system"
      ? systemAppearanceCaption(systemDark)
      : `当前${resolved === "ink" ? "深色" : "浅色"} · ${STITCH_LABEL[preference]}`;

  const menuCaption =
    preference === "system"
      ? `跟随系统 · ${systemDark ? "深色" : "浅色"}`
      : STITCH_LABEL[preference];

  const swatches = (
    <div className="theme-swatches">
      {THEME_OPTIONS.map((opt) => {
        const selected = preference === opt.id;
        const label = STITCH_LABEL[opt.id];
        const hint =
          opt.id === "system" && selected
            ? systemAppearanceCaption(systemDark)
            : opt.hint;
        return (
          <button
            key={opt.id}
            type="button"
            className="theme-swatch"
            role="radio"
            aria-checked={selected}
            aria-pressed={selected}
            title={`${label} · ${hint}`}
            onClick={() => select(opt.id)}
          >
            <span className="theme-swatch-chips" aria-hidden="true">
              <i style={{ background: opt.swatch[0] }} />
              <i style={{ background: opt.swatch[1] }} />
              <i style={{ background: opt.swatch[2] }} />
            </span>
            <span className="theme-swatch-text">
              <strong>{label}</strong>
              <em>{hint}</em>
            </span>
            {selected ? (
              <span className="theme-swatch-check" aria-hidden="true">
                ✓
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  if (variant === "menu") {
    return (
      <div className="theme-picker theme-picker-menu" data-open={menuOpen ? "true" : undefined}>
        <button
          type="button"
          className="theme-menu-trigger"
          aria-expanded={menuOpen}
          aria-haspopup="listbox"
          onClick={() => setMenuOpen((v) => !v)}
        >
          <span className="theme-menu-label">配色</span>
          <span className="theme-menu-caption">{menuCaption}</span>
          <span className="theme-menu-chevron" aria-hidden="true">
            ▾
          </span>
        </button>
        {menuOpen ? (
          <>
            <div className="theme-menu-away" aria-hidden="true" onClick={() => setMenuOpen(false)} />
            <div className="theme-menu-panel" role="listbox" aria-label="界面配色">
              {swatches}
            </div>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="theme-picker"
      data-compact={compact ? "true" : undefined}
      role="radiogroup"
      aria-labelledby={showHeading ? labelId : undefined}
      aria-label={showHeading ? undefined : "界面配色"}
    >
      {showHeading ? (
        <p id={labelId} className="theme-picker-label">
          界面配色 <span className="theme-picker-status">{statusCaption}</span>
        </p>
      ) : null}
      {swatches}
    </div>
  );
}
