const NAME_KEY = "wuliu-board-display-name-v1";
const CURRENCY_KEY = "wuliu-board-base-currency-v1";
const WORKSPACE_KEY = "wuliu-board-workspace-name-v1";

/** Generic default (no real name in the repo); users can rename locally. */
export const DEFAULT_DISPLAY_NAME = "用户";
export const DEFAULT_WORKSPACE_NAME = "华东跨境物流主工作区";
export const DEFAULT_BASE_CURRENCY = "CNY";

export function readDisplayName(): string {
  if (typeof window === "undefined") return DEFAULT_DISPLAY_NAME;
  try {
    const raw = window.localStorage.getItem(NAME_KEY);
    const name = String(raw || "").trim();
    return name || DEFAULT_DISPLAY_NAME;
  } catch {
    return DEFAULT_DISPLAY_NAME;
  }
}

export function writeDisplayName(name: string): void {
  if (typeof window === "undefined") return;
  const next = String(name || "").trim() || DEFAULT_DISPLAY_NAME;
  try {
    window.localStorage.setItem(NAME_KEY, next);
  } catch {
    /* ignore */
  }
}

/** Stitch _17 / settings: workspace label (local only). */
export function readWorkspaceName(): string {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_NAME;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_KEY);
    const name = String(raw || "").trim();
    return name || DEFAULT_WORKSPACE_NAME;
  } catch {
    return DEFAULT_WORKSPACE_NAME;
  }
}

export function writeWorkspaceName(name: string): void {
  if (typeof window === "undefined") return;
  const next = String(name || "").trim() || DEFAULT_WORKSPACE_NAME;
  try {
    window.localStorage.setItem(WORKSPACE_KEY, next);
  } catch {
    /* ignore */
  }
}

/** Settlement currency preference (local; bills still use order currency). */
export function readBaseCurrency(): string {
  if (typeof window === "undefined") return DEFAULT_BASE_CURRENCY;
  try {
    const raw = window.localStorage.getItem(CURRENCY_KEY);
    const code = String(raw || "").trim().toUpperCase();
    return code || DEFAULT_BASE_CURRENCY;
  } catch {
    return DEFAULT_BASE_CURRENCY;
  }
}

export function writeBaseCurrency(code: string): void {
  if (typeof window === "undefined") return;
  const next = String(code || "").trim().toUpperCase() || DEFAULT_BASE_CURRENCY;
  try {
    window.localStorage.setItem(CURRENCY_KEY, next);
  } catch {
    /* ignore */
  }
}

/** First CJK char, else first letter; used for the circular avatar. */
export function avatarGlyph(name: string): string {
  const trimmed = String(name || "").trim();
  if (!trimmed) return "用";
  const cjk = trimmed.match(/[\u3400-\u9fff]/);
  if (cjk?.[0]) return cjk[0];
  return trimmed[0]!.toUpperCase();
}
