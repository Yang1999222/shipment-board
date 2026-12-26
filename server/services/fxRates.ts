/**
 * Exchange rates for the 汇率 page and for converting order amounts to CNY.
 *
 * Sources (all free, no key; the browser never calls them, only this server):
 *   - today:   open.er-api.com, falling back to api.exchangerate-api.com
 *              (the same two upstreams as 随身汇率's gateway);
 *   - history: api.frankfurter.dev (ECB reference rates, business days) to
 *              backfill the order dates of past orders.
 * Stored one row per Asia/Shanghai day in fx_rates (USD based). When nothing
 * is stored yet, 随身汇率's built-in fallback snapshot is used and labelled.
 *
 * Conversion uses the core copied from 随身汇率 (src/fx/core, big.js decimal
 * strings), so the board and the calculator agree to the cent.
 */
import { readFileSync } from "node:fs";
import { asc, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { keep } from "../db/keep.ts";
import { fxRates } from "../db/schema.ts";
import { isWriteFrozen } from "./writeFreeze.ts";
import { cnyPerUnit, fromCnyBase, type RateSnapshot } from "../../src/fx/core/fx/index.ts";
import { isValidDecimal, mul, roundTo } from "../../src/fx/core/money/index.ts";
import { normalizeCurrency } from "../../src/fx/currencyCode.ts";

export { normalizeCurrency };

export const LATEST_UPSTREAMS = [
  { url: "https://open.er-api.com/v6/latest/USD", kind: "v6" as const },
  { url: "https://api.exchangerate-api.com/v4/latest/USD", kind: "v4" as const },
];
export const HISTORY_URL = "https://api.frankfurter.dev/v1";

/** Refresh today's quote when the stored one is older than this. */
export const LIVE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** The page warns when the newest quote is older than this (same as 随身汇率). */
export const STALE_AFTER_MS = 36 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;

export type FxRow = { day: string; source: string; rates: Record<string, string>; fetchedAt: Date };

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * Calendar day in Asia/Shanghai (the board's time zone) as YYYY-MM-DD.
 * China has kept UTC+8 without daylight saving since 1991, so a fixed offset
 * is exact here and ~100× cheaper than an Intl formatter per order (5000
 * orders: 490 ms → a few ms).
 */
export function shanghaiDay(d: Date = new Date()): string {
  const n = Math.floor((d.getTime() + SHANGHAI_OFFSET_MS) / 86_400_000);
  let text = dayTexts.get(n);
  if (text === undefined) {
    text = new Date(n * 86_400_000).toISOString().slice(0, 10);
    if (dayTexts.size > 20_000) dayTexts.clear();
    dayTexts.set(n, text);
  }
  return text;
}
/** 第几天 → 日期文字：每件每次都要算，记住 */
const dayTexts = new Map<number, string>();

/** ECB publishes no rate on Saturday / Sunday: never ask for those days. */
function isWeekend(day: string) {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Automatic fetching off (tests, offline use): FX_REFRESH=0. */
export function fxFetchEnabled() {
  return process.env.FX_REFRESH !== "0";
}

// ── upstream fetch + validation ─────────────────────────────────────────

async function fetchJson(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Keep only positive finite rates as 8-decimal strings; must have USD and CNY
 * and a plausible CNY/USD (2.5–20). Bad data is refused, never stored.
 */
export function cleanUsdRates(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") throw new Error("missing rates");
  const out: Record<string, string> = {};
  for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Z]{3}$/.test(code)) continue;
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) throw new Error(`bad rate for ${code}`);
    out[code] = String(Number(num.toFixed(8)));
  }
  out.USD = "1";
  const cny = Number(out.CNY);
  if (!cny) throw new Error("missing CNY rate");
  const usdPerCny = 1 / cny;
  if (usdPerCny < 0.05 || usdPerCny > 0.4) {
    throw new Error(`implausible USD per CNY: ${usdPerCny.toFixed(4)}`);
  }
  return out;
}

function quoteTime(raw: unknown): Date {
  const t = Date.parse(String(raw || ""));
  return Number.isFinite(t) ? new Date(t) : new Date();
}

/** Today's USD-based rates from the first upstream that answers sanely. */
export async function fetchLatestUsd(): Promise<{ rates: Record<string, string>; fetchedAt: Date; upstream: string }> {
  let lastError: unknown;
  for (const up of LATEST_UPSTREAMS) {
    try {
      const data = (await fetchJson(up.url)) as Record<string, unknown>;
      if (up.kind === "v6" && data.result && data.result !== "success") {
        throw new Error(`upstream result: ${String(data.result)}`);
      }
      const rates = cleanUsdRates(data.rates);
      const fetchedAt = quoteTime(up.kind === "v6" ? data.time_last_update_utc : data.date);
      return { rates, fetchedAt, upstream: new URL(up.url).host };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("all upstreams failed");
}

/** ECB reference rates for each business day in [from, to] (inclusive). */
export async function fetchHistoryUsd(from: string, to: string): Promise<Map<string, Record<string, string>>> {
  const data = (await fetchJson(`${HISTORY_URL}/${from}..${to}?base=USD`, 15_000)) as {
    rates?: Record<string, Record<string, number>>;
  };
  const out = new Map<string, Record<string, string>>();
  for (const [day, rates] of Object.entries(data.rates || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    try {
      out.set(day, cleanUsdRates(rates));
    } catch {
      /* skip a bad day rather than refuse the whole range */
    }
  }
  return out;
}

// ── storage + in-memory index ───────────────────────────────────────────

/** All stored days, oldest first; kept until fx_rates is written. */
export const loadFxIndex = (db: AppDb): Promise<FxRow[]> =>
  keep(db, "fx_index", ["fx_rates"], async () => {
    const rows = await db.select().from(fxRates).orderBy(asc(fxRates.day));
    return rows.map((r) => ({ day: String(r.day), source: r.source, rates: r.rates, fetchedAt: r.fetchedAt }));
  });

let builtin: RateSnapshot | null = null;

/** 随身汇率's built-in snapshot: the last resort, clearly labelled. */
export function builtinSnapshot(): RateSnapshot & { day: string } {
  if (!builtin) {
    const raw = JSON.parse(
      readFileSync(new URL("../../src/fx/assets/fallback-rates.json", import.meta.url), "utf8"),
    ) as { snapshotDate: string; rates: Record<string, string> };
    builtin = fromCnyBase(raw.rates, "builtin", `${raw.snapshotDate}T00:00:00Z`);
  }
  return { ...builtin, day: builtin.fetchedAt.slice(0, 10) };
}

/** Save today's quote (overwrites an earlier quote of the same day). */
export async function saveLiveRates(db: AppDb, rates: Record<string, string>, fetchedAt: Date, day = shanghaiDay()) {
  await db
    .insert(fxRates)
    .values({ day, source: "live", rates, fetchedAt })
    .onConflictDoUpdate({
      target: fxRates.day,
      set: { source: "live", rates, fetchedAt, updatedAt: sql`now()` },
    });
}

let refreshing: Promise<unknown> | null = null;

/**
 * Fetch and store today's rates. Concurrent callers share one request.
 * Returns the stored row, or throws when every upstream failed.
 */
export async function refreshLatestRates(db: AppDb) {
  if (refreshing) return refreshing as Promise<{ day: string; fetchedAt: Date; upstream: string }>;
  const job = (async () => {
    const { rates, fetchedAt, upstream } = await fetchLatestUsd();
    // 取的时候开始停写的，不写进库
    if (isWriteFrozen()) throw new Error("停写中，汇率没有更新");
    const day = shanghaiDay();
    await saveLiveRates(db, rates, fetchedAt, day);
    return { day, fetchedAt, upstream };
  })();
  refreshing = job;
  try {
    return await job;
  } finally {
    refreshing = null;
  }
}

/** Refresh in the background when today's quote is missing or old. Never throws. */
export async function refreshIfStale(db: AppDb, opts?: { force?: boolean }) {
  if (!fxFetchEnabled() && !opts?.force) return { refreshed: false, reason: "disabled" as const };
  if (isWriteFrozen()) return { refreshed: false, reason: "frozen" as const };
  const rows = await loadFxIndex(db);
  const today = shanghaiDay();
  const live = [...rows].reverse().find((r) => r.source === "live");
  const fresh = live && live.day === today && Date.now() - live.fetchedAt.getTime() < LIVE_MAX_AGE_MS;
  // The quote time is the upstream's; it can lag a day. Also look at when we stored it.
  if (fresh && !opts?.force) return { refreshed: false, reason: "fresh" as const };
  try {
    await refreshLatestRates(db);
    return { refreshed: true as const };
  } catch (err) {
    console.error("[fx] refresh failed", err instanceof Error ? err.message : err);
    return { refreshed: false, reason: "failed" as const, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Days already tried for history this process (weekends have no ECB rate). */
const historyTried = new Set<string>();
/** 没取到的，隔这么久再试：连不上时每次都要等到超时 */
const RETRY_AFTER_MS = 5 * 60 * 1000;
const historyFailedAt = new WeakMap<object, number>();

/**
 * Make sure past order dates have a stored rate: fetch the missing range from
 * the ECB history in one request and keep only days not stored yet.
 * Today and future days are left to the live quote. Never throws.
 */
export function ensureHistory(db: AppDb, days: string[]): ReturnType<typeof ensureHistoryNow> {
  // One at a time: startup backfill and a bill opened at the same moment would
  // otherwise both fetch the same range. A later caller sees what the earlier
  // one stored and only asks for what is still missing.
  const run = historyQueue.then(() => ensureHistoryNow(db, days));
  historyQueue = run.catch(() => undefined);
  return run;
}

let historyQueue: Promise<unknown> = Promise.resolve();

async function ensureHistoryNow(db: AppDb, days: string[]) {
  if (!fxFetchEnabled()) return { inserted: 0, skipped: "disabled" as const };
  if (isWriteFrozen()) return { inserted: 0, skipped: "frozen" as const };
  if (Date.now() - (historyFailedAt.get(db) ?? -Infinity) < RETRY_AFTER_MS) return { inserted: 0, skipped: "failed_lately" as const };
  const today = shanghaiDay();
  const stored = new Set((await loadFxIndex(db)).map((r) => r.day));
  const missing = [...new Set(days)]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < today && d >= "1999-01-04")
    .filter((d) => !stored.has(d) && !historyTried.has(d) && !isWeekend(d))
    .sort();
  if (!missing.length) return { inserted: 0 };
  // Start a few days early so a Monday order can fall back to Friday's rate.
  const from = new Date(Date.parse(`${missing[0]}T00:00:00Z`) - 4 * 86_400_000).toISOString().slice(0, 10);
  const to = missing[missing.length - 1]!;
  try {
    const got = await fetchHistoryUsd(from, to);
    if (isWriteFrozen()) return { inserted: 0, skipped: "frozen" as const };
    const fresh = [...got].filter(([day]) => !stored.has(day)).map(([day, rates]) => ({ day, source: "history", rates, fetchedAt: new Date(`${day}T16:00:00Z`) }));
    let inserted = 0;
    for (let i = 0; i < fresh.length; i += 500)
      inserted += (await db.insert(fxRates).values(fresh.slice(i, i + 500)).onConflictDoNothing().returning({ day: fxRates.day })).length;
    for (const d of missing) historyTried.add(d);
    historyFailedAt.delete(db);
    return { inserted };
  } catch (err) {
    historyFailedAt.set(db, Date.now());
    console.error("[fx] history backfill failed", err instanceof Error ? err.message.slice(0, 200) : err);
    return { inserted: 0, failed: true as const };
  }
}

// ── lookup + conversion ─────────────────────────────────────────────────

export type RatePick = {
  rates: Record<string, string>;
  day: string;
  source: "live" | "history" | "builtin";
  /** true = a rate of exactly the requested day. */
  exact: boolean;
};

/**
 * The rate snapshot for a day that knows `currency`: that day, else the
 * closest earlier day, else the earliest later day, else the built-in one.
 */
export function pickRates(rows: FxRow[], day: string, currency: string): RatePick | null {
  // v2.3.0: per-currency sorted index + binary search instead of scanning every
  // stored day for every order (5000 orders × a few hundred days).
  const { days, list } = currencyIndex(rows, currency);
  let lo = 0;
  let hi = days.length; // first index with days[i] > day
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (days[mid]! <= day) lo = mid + 1;
    else hi = mid;
  }
  // Closest earlier (or same) day; else the earliest later day.
  const hit = lo > 0 ? list[lo - 1] : list[0];
  if (hit) {
    return { rates: hit.rates, day: hit.day, source: hit.source === "live" ? "live" : "history", exact: hit.day === day };
  }
  const b = builtinSnapshot();
  if (!b.rates[currency]) return null;
  return { rates: b.rates, day: b.day, source: "builtin", exact: false };
}

type CurrencyIndex = { days: string[]; list: FxRow[] };
const currencyIndexes = new WeakMap<FxRow[], Map<string, CurrencyIndex>>();

/** Rows (oldest first, as loadFxIndex returns them) that know both `currency` and CNY. */
function currencyIndex(rows: FxRow[], currency: string): CurrencyIndex {
  let byCur = currencyIndexes.get(rows);
  if (!byCur) currencyIndexes.set(rows, (byCur = new Map()));
  let idx = byCur.get(currency);
  if (!idx) {
    const list = rows.filter((r) => r.rates[currency] && r.rates.CNY);
    // loadFxIndex sorts by day; sort again only if a caller passed rows out of order.
    for (let i = 1; i < list.length; i++) {
      if (list[i - 1]!.day > list[i]!.day) {
        list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
        break;
      }
    }
    idx = { days: list.map((r) => r.day), list };
    byCur.set(currency, idx);
  }
  return idx;
}

/** CNY per unit for one rate snapshot, computed once per (snapshot, currency). */
const unitRates = new WeakMap<Record<string, string>, Map<string, string>>();
function cachedCnyPerUnit(rates: Record<string, string>, day: string, currency: string): string {
  let byCur = unitRates.get(rates);
  if (!byCur) unitRates.set(rates, (byCur = new Map()));
  let rate = byCur.get(currency);
  if (rate === undefined) {
    rate = cnyPerUnit({ base: "USD", rates, source: "live", fetchedAt: day }, currency);
    byCur.set(currency, rate);
  }
  return rate;
}

export type CnyValue = {
  /** Amount in CNY, 2 decimals. */
  cny: string;
  /** CNY per 1 unit of the order currency. */
  rate: string;
  rateDay: string;
  /** manual = 订单上锁定的汇率（汇率换算页「写入该订单账单」，v2.3.0）。 */
  rateSource: "same" | "live" | "history" | "builtin" | "manual";
  exact: boolean;
};

/** A locked rate as stored on the order: positive decimal, else null. */
export function lockedRate(raw: string | number | null | undefined): string | null {
  const v = raw == null ? "" : String(raw).trim();
  if (!v || !isValidDecimal(v) || !(Number(v) > 0)) return null;
  return v;
}

/** Order amount → CNY at the rate of `day`. null when amount or currency is unusable. */
export function amountToCny(
  rows: FxRow[],
  amount: string | number | null | undefined,
  currencyRaw: string | null | undefined,
  day: string,
  /** orders.fx_rate：手动锁定的「1 单位原币 = ? 人民币」，有就优先用。 */
  locked?: string | number | null,
): CnyValue | null {
  const amt = amount == null ? "" : String(amount).trim();
  if (!amt || !isValidDecimal(amt)) return null;
  const currency = normalizeCurrency(currencyRaw);
  if (!currency) return null;
  if (currency === "CNY") {
    return { cny: roundTo(amt, 2), rate: "1", rateDay: day, rateSource: "same", exact: true };
  }
  const manual = lockedRate(locked);
  if (manual) {
    return { cny: roundTo(mul(amt, manual), 2), rate: roundTo(manual, 6), rateDay: day, rateSource: "manual", exact: true };
  }
  const pick = pickRates(rows, day, currency);
  if (!pick) return null;
  const rate = cachedCnyPerUnit(pick.rates, pick.day, currency);
  return {
    cny: roundTo(mul(amt, rate), 2),
    rate: roundTo(rate, 6),
    rateDay: pick.day,
    rateSource: pick.source,
    exact: pick.exact,
  };
}

/** Day used to convert an order: its order date, else when it was recorded. */
export function orderDay(o: { orderedAt?: Date | string | null; createdAt?: Date | string | null }): string {
  const raw = o.orderedAt || o.createdAt;
  const d = raw ? new Date(raw) : new Date();
  return shanghaiDay(Number.isFinite(d.getTime()) ? d : new Date());
}

/** What the 汇率 page shows: newest snapshot, its age, where it came from. */
export async function latestRatesView(db: AppDb) {
  const rows = await loadFxIndex(db);
  const live = [...rows].reverse().find((r) => r.source === "live");
  const today = shanghaiDay();
  if (live) {
    const ageMs = Date.now() - live.fetchedAt.getTime();
    return {
      base: "USD" as const,
      rates: live.rates,
      source: live.day === today ? ("live" as const) : ("cache" as const),
      day: live.day,
      fetchedAt: live.fetchedAt.toISOString(),
      stale: ageMs > STALE_AFTER_MS,
    };
  }
  const b = builtinSnapshot();
  return { base: "USD" as const, rates: b.rates, source: "builtin" as const, day: b.day, fetchedAt: b.fetchedAt, stale: true };
}

/** Test hook: wipe the in-memory state. */
export function resetFxMemory() {
  historyTried.clear();
}

