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

/** "YYYY-MM-DD" → 今年的「12-27」；不是今年的写全「2026-12-27」。今年是哪年按北京时间。 */
export function dayInYear(day: string, nowMs = Date.now()): string {
  return day.slice(shanghaiMinute(nowMs).slice(0, 5) === day.slice(0, 5) ? 5 : 0, 10);
}

/** ms → 今年的「12-27 08:40」；不是今年的「2026-12-27 08:40」（北京时间）；不是时间 ""。 */
export function minuteInYear(ms: number, nowMs = Date.now()): string {
  const text = shanghaiMinute(ms);
  return text && dayInYear(text, nowMs) + text.slice(10);
}
