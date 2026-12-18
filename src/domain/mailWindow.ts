/**
 * v2.34.0 邮件拉取范围 · 日历选择 (Stitch「录入与运维 · 邮件拉取范围」).
 *
 * A pull window is two Asia/Shanghai wall-clock times, "YYYY-MM-DDTHH:mm",
 * from and to, both included. Pure helpers shared by the page and the server:
 * the quick ranges, the 90-day limit, splitting a long range into pulls, and
 * the labels. Shanghai has no daylight saving, so a fixed +8 h is exact.
 */

export const MAIL_WINDOW_MAX_DAYS = 90;

export type MailPreset = "since_last" | "today" | "3d" | "7d" | "30d" | "month" | "custom";
export type MailWindow = { from: string; to: string };

export const MAIL_PRESETS: MailPreset[] = ["since_last", "today", "3d", "7d", "30d", "month", "custom"];

export const MAIL_PRESET_LABEL: Record<MailPreset, string> = {
  since_last: "自上次拉取以来",
  today: "今天",
  "3d": "最近 3 天",
  "7d": "最近 7 天",
  "30d": "最近 30 天",
  month: "本月",
  custom: "自定义",
};

const OFFSET = 8 * 3_600_000;
const DAY = 86_400_000;
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:mm" (Shanghai) for an instant. */
export function shLocal(ms: number): string {
  const d = new Date(ms + OFFSET);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** "YYYY-MM-DD" (Shanghai) for an instant. */
export function shDay(ms: number): string {
  return shLocal(ms).slice(0, 10);
}

/** The instant of a Shanghai wall-clock time; null when malformed. */
export function shMs(local: string): number | null {
  const m = LOCAL_RE.exec(local) || (DAY_RE.exec(local) ? [...DAY_RE.exec(local)!, "00", "00"] : null);
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi) - OFFSET;
  // Reject 02-30 and the like: it would roll over to another day.
  return shLocal(ms) === `${m[1]}-${m[2]}-${m[3]}T${pad(h)}:${pad(mi)}` ? ms : null;
}

export function addDays(day: string, n: number): string {
  const ms = shMs(day);
  return ms === null ? day : shDay(ms + n * DAY);
}

/** Whole days from a to b ("YYYY-MM-DD"); b later is positive. */
export function dayDiff(a: string, b: string): number {
  const x = shMs(a);
  const y = shMs(b);
  return x === null || y === null ? 0 : Math.round((y - x) / DAY);
}

/** Calendar days a window touches, both ends included. */
export function windowDays(w: MailWindow): number {
  return dayDiff(w.from.slice(0, 10), w.to.slice(0, 10)) + 1;
}

export function dayWindow(fromDay: string, toDay: string): MailWindow {
  return { from: `${fromDay}T00:00`, to: `${toDay}T23:59` };
}

/** The window a quick range means right now; null for 自上次拉取以来 and 自定义. */
export function presetWindow(preset: MailPreset, nowMs: number): MailWindow | null {
  const today = shDay(nowMs);
  const back = (n: number) => dayWindow(addDays(today, -(n - 1)), today);
  switch (preset) {
    case "today":
      return back(1);
    case "3d":
      return back(3);
    case "7d":
      return back(7);
    case "30d":
      return back(30);
    case "month":
      return dayWindow(`${today.slice(0, 8)}01`, today);
    default:
      return null;
  }
}

export type WindowCheck =
  | { ok: true; days: number; fromMs: number; toMs: number }
  | { ok: false; reason: "invalid" | "order" | "future" | "too_long"; days: number; message: string };

/**
 * Is this window something one pull can take? The end may be later today
 * (the server stops at now); a later day, a reversed range or more than 90
 * days is refused.
 */
export function checkWindow(w: MailWindow | null | undefined, nowMs: number): WindowCheck {
  const fromMs = w ? shMs(w.from) : null;
  const toMs = w ? shMs(w.to) : null;
  if (!w || fromMs === null || toMs === null) {
    return { ok: false, reason: "invalid", days: 0, message: "拉取范围的日期不对，请重新选择" };
  }
  const days = windowDays(w);
  if (fromMs > toMs) return { ok: false, reason: "order", days, message: "开始时间晚于结束时间，请重新选择" };
  if (w.to.slice(0, 10) > shDay(nowMs) || fromMs > nowMs) {
    return { ok: false, reason: "future", days, message: "不能选今天以后的日期" };
  }
  if (days > MAIL_WINDOW_MAX_DAYS) {
    return {
      ok: false,
      reason: "too_long",
      days,
      message: `所选范围 ${days} 天，超过 ${MAIL_WINDOW_MAX_DAYS} 天上限`,
    };
  }
  return { ok: true, days, fromMs, toMs: Math.min(toMs + 59_999, nowMs) };
}

/** The last 90 days up to the window's end (「改为最近 90 天」). */
export function lastDaysWindow(w: MailWindow, n = MAIL_WINDOW_MAX_DAYS): MailWindow {
  const toDay = w.to.slice(0, 10);
  return { from: `${addDays(toDay, -(n - 1))}T00:00`, to: w.to };
}

/** Oldest first, each at most 90 days (「分两次拉取」). */
export function splitWindow(w: MailWindow, n = MAIL_WINDOW_MAX_DAYS): MailWindow[] {
  const out: MailWindow[] = [];
  let from = w.from;
  const endDay = w.to.slice(0, 10);
  for (let guard = 0; guard < 50; guard++) {
    const startDay = from.slice(0, 10);
    const lastDay = addDays(startDay, n - 1);
    if (lastDay >= endDay) {
      out.push({ from, to: w.to });
      break;
    }
    out.push({ from, to: `${lastDay}T23:59` });
    from = `${addDays(lastDay, 1)}T00:00`;
  }
  return out;
}

/** The latest day that can end a range starting on startDay. */
export function lastEndDay(startDay: string, today: string): string {
  const cap = addDays(startDay, MAIL_WINDOW_MAX_DAYS - 1);
  return cap < today ? cap : today;
}

function cnDay(day: string, withYear: boolean): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${withYear ? `${y} 年 ` : ""}${m}月${d}日`;
}

function hm(local: string): string {
  return local.slice(11, 16);
}

/** 「12月1日 – 12月11日 · 11 天」; times appear when they are not whole days. */
export function windowLabel(w: MailWindow, nowMs: number): string {
  const a = w.from.slice(0, 10);
  const b = w.to.slice(0, 10);
  const year = shDay(nowMs).slice(0, 4);
  const withYear = a.slice(0, 4) !== year || b.slice(0, 4) !== year;
  const fromT = hm(w.from) !== "00:00" ? ` ${hm(w.from)}` : "";
  const toT = hm(w.to) !== "23:59" ? ` ${hm(w.to)}` : "";
  const head = a === b && !fromT && !toT ? cnDay(a, withYear) : `${cnDay(a, withYear)}${fromT} – ${cnDay(b, withYear)}${toT}`;
  return `${head} · ${windowDays(w)} 天`;
}

/** 「12/1 – 12/11」 for the pull button. */
export function windowShort(w: MailWindow): string {
  const s = (day: string) => {
    const [, m, d] = day.split("-").map(Number);
    return `${m}/${d}`;
  };
  const a = w.from.slice(0, 10);
  const b = w.to.slice(0, 10);
  return a === b ? s(a) : `${s(a)} – ${s(b)}`;
}

/** The IMAP SEARCH dates: a day wider on each side, the exact cut is done per mail. */
export function imapBounds(fromMs: number, toMs: number): { since: Date; before: Date } {
  return { since: new Date(fromMs - DAY), before: new Date(toMs + 2 * DAY) };
}

/** Month grid (Monday first): leading blanks as null, then "YYYY-MM-DD". */
export function monthGrid(year: number, month: number): (string | null)[] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= count; d++) cells.push(`${year}-${pad(month)}-${pad(d)}`);
  return cells;
}

export function shiftMonth(year: number, month: number, by: number): { year: number; month: number } {
  const i = year * 12 + (month - 1) + by;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
}
