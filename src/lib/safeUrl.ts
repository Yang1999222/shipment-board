/**
 * Validate external navigation and popup URLs before rendering links or assigning location.href.
 */
export function safeExternalUrl(
  raw: string | null | undefined,
  allowedHosts?: readonly string[],
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  if (allowedHosts && allowedHosts.length > 0) {
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!allowedHosts.some((h) => h.toLowerCase() === host)) return null;
  }
  return parsed.toString();
}

/**
 * Open a blank tab/popup with opener severed immediately. If `url` is supplied,
 * validate it via `safeExternalUrl` before opening/navigating.
 */
export function openBlankPopup(
  url?: string,
  allowedHosts?: readonly string[],
): Window | null {
  if (typeof window === "undefined" || typeof window.open !== "function") return null;
  let safeTarget: string | null = null;
  if (url !== undefined) {
    safeTarget = safeExternalUrl(url, allowedHosts);
    if (!safeTarget) return null;
  }
  const win = window.open("", "_blank");
  if (!win) return null;
  try {
    win.opener = null;
  } catch {
    /* ignore if opener is read-only */
  }
  if (safeTarget) {
    win.location.href = safeTarget;
  }
  return win;
}
