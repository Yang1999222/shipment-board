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

/** 这一处的网址：详情带 `#/s/…`，别的页面不带。 */
export function placeUrl(detailId: string | null): string {
  return detailId ? `#/s/${encodeURIComponent(detailId)}` : `${location.pathname}${location.search}`;
}
