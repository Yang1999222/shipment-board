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

type Row = { pageId?: string; id: string; serverOrderId?: string; serverPackageId?: string };

/**
 * 详情页要看的那一行。还没有包裹的单，编号是 `server-订单-订单-none`；填上第一个运单号就换成
 * `server-订单-包裹`，拿旧编号来的（正开着的页面、浏览器历史、存下的网址）也找得到。
 */
export function findDetailRow<T extends Row>(rows: readonly T[], detailId: string): T | null {
  const hit = rows.find((s) => (s.pageId || s.id) === detailId);
  if (hit) return hit;
  const orderId = /^server-(.+)-\1-none$/.exec(detailId)?.[1];
  return (orderId && rows.find((s) => s.serverOrderId === orderId && s.serverPackageId)) || null;
}

/** 这一处的网址：详情带 `#/s/…`，别的页面不带。 */
export function placeUrl(detailId: string | null): string {
  return detailId ? `#/s/${encodeURIComponent(detailId)}` : `${location.pathname}${location.search}`;
}
