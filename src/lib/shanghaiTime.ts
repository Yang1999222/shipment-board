/**
 * Asia/Shanghai wall-clock text without Intl (v2.6.1). China has had no
 * daylight saving since 1991, so a fixed UTC+8 gives the same text as
 * Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai" }) — at ~1/20 of
 * the cost. 今日待办 / 核实 format one or two stamps per card, 900+ cards at
 * 5000 orders.
 */
const SHANGHAI_MS = 8 * 60 * 60 * 1000;
/** Largest |ms| a Date can hold. */
const MAX_DATE_MS = 8.64e15;

/** ms → "YYYY-MM-DD HH:mm" (Asia/Shanghai); "" when not a usable time. */
export function shanghaiMinute(ms: number): string {
  if (!Number.isFinite(ms) || Math.abs(ms + SHANGHAI_MS) > MAX_DATE_MS) return "";
  const iso = new Date(ms + SHANGHAI_MS).toISOString();
  // Years outside 0000–9999 come out as ±YYYYYY-…: not worth special-casing.
  if (iso.length !== 24) return "";
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}
