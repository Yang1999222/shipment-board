export const THEME_STORAGE_KEY = "wuliu-theme-preference";

/**
 * Stitch round-1 palettes (ids kept stable for localStorage):
 * sand=经典青绿, ocean=海洋蓝, bamboo=潮感红白, ink=石墨夜间.
 * Legacy `slate` reads as ink.
 */
export type ThemePreference =
  | "system"
  | "sand"
  | "ocean"
  | "bamboo"
  | "ink"
  | "slate";

/** Concrete palette applied to <html data-theme>. */
export type ResolvedTheme = "sand" | "ocean" | "bamboo" | "ink";

export const THEME_OPTIONS: {
  id: Exclude<ThemePreference, "slate">;
  label: string;
  hint: string;
  swatch: [string, string, string];
}[] = [
  {
    id: "system",
    label: "跟随系统",
    hint: "浅色→经典青绿 · 深色→石墨夜间",
    swatch: ["#F2F6F6", "#11161C", "#0F766E"],
  },
  {
    id: "sand",
    label: "经典青绿",
    hint: "默认浅色 · Stitch 青绿",
    swatch: ["#13183B", "#F7FAF8", "#0F766E"],
  },
  {
    id: "ocean",
    label: "海洋蓝",
    hint: "冷色浅色 · Stitch 海蓝",
    swatch: ["#142C4D", "#F2F6FC", "#225DA8"],
  },
  {
    id: "bamboo",
    label: "潮感红白",
    hint: "暖红侧栏 · Stitch 红白",
    swatch: ["#49202A", "#FBF5F5", "#9F3048"],
  },
  {
    id: "ink",
    label: "石墨夜间",
    hint: "深色护眼 · Stitch 石墨",
    swatch: ["#11161C", "#242C36", "#75D4BA"],
  },
];

export function isThemePreference(value: string | null): value is ThemePreference {
  if (!value) return false;
  if (value === "slate") return true;
  return THEME_OPTIONS.some((o) => o.id === value);
}

export function readThemePreference(): Exclude<ThemePreference, "slate"> {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "slate") return "ink";
    if (isThemePreference(raw) && raw !== "slate") return raw;
  } catch {
    /* ignore */
  }
  return "sand";
}

export function systemPrefersDark(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches)
    );
  } catch {
    return false;
  }
}

export function resolveTheme(
  preference: ThemePreference,
  prefersDark: boolean = systemPrefersDark(),
): ResolvedTheme {
  if (preference === "slate") return "ink";
  if (preference === "system") {
    return prefersDark ? "ink" : "sand";
  }
  return preference;
}

export function applyTheme(preference: ThemePreference) {
  const stored: Exclude<ThemePreference, "slate"> =
    preference === "slate" ? "ink" : preference;
  const resolved = resolveTheme(stored);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themePreference = stored;
    root.style.colorScheme = resolved === "ink" ? "dark" : "light";
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, stored);
  } catch {
    /* ignore */
  }
  return resolved;
}

/** Caption next to 「跟随系统」 when that mode is selected. */
export function systemAppearanceCaption(
  prefersDark: boolean = systemPrefersDark(),
): string {
  return prefersDark ? "当前深色 · 石墨夜间" : "当前浅色 · 经典青绿";
}
