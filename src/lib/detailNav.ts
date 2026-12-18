/** Hash route for full-page shipment detail: `#/s/<pageId>`. */

export function readDetailPageId(
  hash = typeof location !== "undefined" ? location.hash : "",
): string | null {
  const m = String(hash || "").match(/^#\/s\/(.+)$/);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function openDetailPage(pageId: string): void {
  const id = pageId.trim();
  if (!id || typeof location === "undefined") return;
  const next = `#/s/${encodeURIComponent(id)}`;
  if (location.hash === next) {
    // Force listeners when re-opening the same id
    window.dispatchEvent(new Event("hashchange"));
    return;
  }
  location.hash = next;
}

export function closeDetailPage(): void {
  if (typeof location === "undefined") return;
  if (!readDetailPageId()) return;
  const url = `${location.pathname}${location.search}`;
  history.pushState("", document.title, url);
  window.dispatchEvent(new Event("hashchange"));
}
