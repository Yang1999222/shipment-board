/**
 * 同步时间 (v2.4.0): when the server runs the system sync (dailySync.ts).
 *
 *   interval — every N minutes, timed from the last run (the old behaviour)
 *   times    — at fixed Shanghai clock times on chosen weekdays
 *   off      — no regular runs
 * plus `dates`: one-off Shanghai date-times, each run once whatever the mode.
 *
 * Pure functions only; the timer lives in dailySync.ts. Shanghai has no DST,
 * so a clock time is the UTC instant minus 8 hours.
 */

export type SyncScheduleMode = "interval" | "times" | "off";

export type SyncScheduleConfig = {
  mode: SyncScheduleMode;
  /** interval mode: minutes between runs. */
  everyMinutes: number;
  /** times mode: "HH:MM" in Shanghai time, sorted, unique. */
  times: string[];
  /** times mode: 1 = Monday … 7 = Sunday, sorted, unique. */
  weekdays: number[];
  /** One-off runs: "YYYY-MM-DDTHH:MM" in Shanghai time, sorted, unique. */
  dates: string[];
};

export const SYNC_INTERVAL_CHOICES = [30, 60, 120, 180, 360, 720, 1440];
export const MAX_SYNC_TIMES = 12;
export const MAX_SYNC_DATES = 20;
/** A slot missed while the board was off is still run if it is this recent. */
export const CATCH_UP_MS = 6 * 3_600_000;
/** Never sooner than this after planning (lets the server finish starting). */
export const MIN_DELAY_MS = 5_000;

const SHANGHAI_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

export function defaultSyncSchedule(everyMinutes = 360): SyncScheduleConfig {
  return {
    mode: everyMinutes > 0 ? "interval" : "off",
    everyMinutes: everyMinutes > 0 ? everyMinutes : 360,
    times: ["08:00", "20:00"],
    weekdays: [...ALL_WEEKDAYS],
    dates: [],
  };
}

/** "2026-12-20T09:30" (Shanghai) → epoch ms, or null when it is not a real date. */
export function shanghaiDateTimeMs(s: string): number | null {
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const utc = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(utc);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return utc - SHANGHAI_MS;
}

type Check = { ok: true; value: SyncScheduleConfig } | { ok: false; message: string };

/**
 * Validate a schedule from the page. `nowMs` drops one-off dates already
 * past; pass null when reading the settings file (keeps them, ignored later).
 */
export function checkSyncSchedule(raw: unknown, nowMs: number | null): Check {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "同步时间格式不对" };
  const r = raw as Record<string, unknown>;
  const mode = r.mode;
  if (mode !== "interval" && mode !== "times" && mode !== "off") {
    return { ok: false, message: "mode 须为 interval / times / off" };
  }
  const base = defaultSyncSchedule();
  const every = r.everyMinutes ?? base.everyMinutes;
  if (!(typeof every === "number" && SYNC_INTERVAL_CHOICES.includes(every))) {
    return { ok: false, message: `间隔须为 ${SYNC_INTERVAL_CHOICES.join(" / ")} 分钟` };
  }
  const list = (v: unknown) => (Array.isArray(v) ? v : v == null ? null : undefined);

  const rawTimes = list(r.times);
  if (rawTimes === undefined) return { ok: false, message: "times 须为列表" };
  const times = [...new Set((rawTimes ?? base.times).map(String))].sort();
  const badTime = times.find((t) => !TIME_RE.test(t));
  if (badTime) return { ok: false, message: `时间「${badTime}」不对，应为 08:30 这样的格式` };
  if (times.length > MAX_SYNC_TIMES) return { ok: false, message: `每天最多 ${MAX_SYNC_TIMES} 个时间` };

  const rawDays = list(r.weekdays);
  if (rawDays === undefined) return { ok: false, message: "weekdays 须为列表" };
  const weekdays = [...new Set(rawDays ?? base.weekdays)].sort() as unknown[];
  if (weekdays.some((d) => !(typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7))) {
    return { ok: false, message: "星期须为 1（周一）到 7（周日）" };
  }

  const rawDates = list(r.dates);
  if (rawDates === undefined) return { ok: false, message: "dates 须为列表" };
  let dates = [...new Set((rawDates ?? []).map(String))].sort();
  const badDate = dates.find((d) => shanghaiDateTimeMs(d) === null);
  if (badDate) return { ok: false, message: `日期时间「${badDate}」不对，应为 2026-12-20T09:30 这样的格式` };
  if (nowMs !== null) dates = dates.filter((d) => shanghaiDateTimeMs(d)! > nowMs);
  if (dates.length > MAX_SYNC_DATES) return { ok: false, message: `指定日期最多 ${MAX_SYNC_DATES} 个` };

  if (mode === "times" && times.length === 0) return { ok: false, message: "每天定时至少要选一个时间" };
  if (mode === "times" && weekdays.length === 0) return { ok: false, message: "每天定时至少要选一天" };

  return { ok: true, value: { mode, everyMinutes: every, times, weekdays: weekdays as number[], dates } };
}

/** Shanghai calendar day number (days since epoch) of an instant. */
function shanghaiDayNo(ms: number) {
  return Math.floor((ms + SHANGHAI_MS) / DAY_MS);
}

/** 1 = Monday … 7 = Sunday for a Shanghai day number (day 0 was a Thursday). */
function weekdayOf(dayNo: number) {
  return ((dayNo + 3) % 7) + 1;
}

function slotMs(dayNo: number, hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return dayNo * DAY_MS - SHANGHAI_MS + h * 3_600_000 + m * 60_000;
}

/** Every slot of the times mode in [fromMs, toMs]. */
function timeSlots(cfg: SyncScheduleConfig, fromMs: number, toMs: number): number[] {
  const out: number[] = [];
  const days = new Set(cfg.weekdays);
  for (let d = shanghaiDayNo(fromMs); d <= shanghaiDayNo(toMs); d++) {
    if (!days.has(weekdayOf(d))) continue;
    for (const t of cfg.times) {
      const s = slotMs(d, t);
      if (s >= fromMs && s <= toMs) out.push(s);
    }
  }
  return out;
}

/**
 * When the next sync should start, or null when nothing is planned.
 * `lastRunMs` is the start of the latest sync (0 = never): a slot is missed
 * only when no sync started at or after it, and a missed slot from the last
 * CATCH_UP_MS is run right away (the board was off or asleep at the time).
 */
export function nextSyncAt(cfg: SyncScheduleConfig, lastRunMs: number, nowMs: number): number | null {
  const soonest = nowMs + MIN_DELAY_MS;
  let best = Infinity;
  const take = (ms: number) => {
    if (ms < best) best = ms;
  };
  const missed = (slot: number) => slot <= nowMs && slot > nowMs - CATCH_UP_MS && slot > lastRunMs;

  if (cfg.mode === "interval") {
    const every = cfg.everyMinutes * 60_000;
    take(nowMs + Math.min(Math.max(lastRunMs + every - nowMs, MIN_DELAY_MS), every));
  } else if (cfg.mode === "times" && cfg.times.length && cfg.weekdays.length) {
    for (const s of timeSlots(cfg, nowMs - CATCH_UP_MS, nowMs + 8 * DAY_MS)) {
      if (s > nowMs) take(Math.max(s, soonest));
      else if (missed(s)) take(soonest);
    }
  }
  for (const d of cfg.dates) {
    const s = shanghaiDateTimeMs(d);
    if (s === null) continue;
    if (s > nowMs) take(Math.max(s, soonest));
    else if (missed(s)) take(soonest);
  }
  return Number.isFinite(best) ? best : null;
}

const WEEKDAY_NAMES = ["", "一", "二", "三", "四", "五", "六", "日"];

export function weekdaysLabel(days: number[]): string {
  const k = [...days].sort().join("");
  if (k === "1234567") return "每天";
  if (k === "12345") return "工作日";
  if (k === "67") return "周末";
  return `每周${days.map((d) => WEEKDAY_NAMES[d]).join("、")}`;
}

export function intervalLabel(minutes: number): string {
  if (minutes % 60 === 0) return `每 ${minutes / 60} 小时`;
  return `每 ${minutes} 分钟`;
}

/** 「每天 08:00、20:00」「每 6 小时」「已关闭」, plus 「另有 2 个指定时间」. */
export function syncScheduleLabel(cfg: SyncScheduleConfig, nowMs: number): string {
  const head =
    cfg.mode === "interval"
      ? intervalLabel(cfg.everyMinutes)
      : cfg.mode === "times"
        ? `${weekdaysLabel(cfg.weekdays)} ${cfg.times.join("、")}`
        : "定时同步已关闭";
  const upcoming = cfg.dates.filter((d) => (shanghaiDateTimeMs(d) ?? 0) > nowMs).length;
  return upcoming ? `${head} · 另有 ${upcoming} 个指定时间` : head;
}
