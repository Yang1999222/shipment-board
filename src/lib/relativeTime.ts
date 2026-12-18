/** Relative clock for board cards / detail sync lines (zh-CN, Asia/Shanghai wall). */

export function formatRelativeZh(
  iso: string | null | undefined,
  nowMs = Date.now(),
): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const delta = Math.max(0, nowMs - ms);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return "刚刚";
  if (delta < hour) return `${Math.floor(delta / minute)} 分钟前`;
  // Stitch copy keeps hour units through the 48h/72h stop-watch window.
  if (delta < 4 * day) return `${Math.floor(delta / hour)} 小时前`;
  const days = Math.floor(delta / day);
  if (days < 30) return `${days} 天前`;
  return `${Math.floor(days / 30)} 个月前`;
}

/** Quiet hours since last logistics event; null when unknown. */
export function quietHoursSince(
  iso: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 3_600_000));
}
