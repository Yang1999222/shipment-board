/**
 * 汇率服务 + 订单折合人民币 + 账单。外部汇率接口全部用假 fetch。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { fxRates, orders } from "../../server/db/schema.ts";
import { eq } from "drizzle-orm";
import { backfillOrderRates, buildBill } from "../../server/services/bill.ts";
import {
  amountToCny,
  cleanUsdRates,
  ensureHistory,
  latestRatesView,
  loadFxIndex,
  normalizeCurrency,
  pickRates,
  refreshIfStale,
  refreshLatestRates,
  resetFxMemory,
  saveLiveRates,
  shanghaiDay,
  type FxRow,
} from "../../server/services/fxRates.ts";
import { createOrder, getOrder, listOrders } from "../../server/services/orders.ts";

const USD = (cny: number, jpy: number, extra: Record<string, number> = {}) => ({ USD: 1, CNY: cny, JPY: jpy, ...extra });

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("fx pure helpers", () => {
  it("cleans and validates upstream rates", () => {
    expect(cleanUsdRates({ USD: 1, CNY: 7.2, JPY: 150.123456789, bad: 3 })).toEqual({ USD: "1", CNY: "7.2", JPY: "150.12345679" });
    expect(() => cleanUsdRates({ USD: 1, JPY: 150 })).toThrow(/CNY/);
    expect(() => cleanUsdRates({ USD: 1, CNY: -1 })).toThrow(/bad rate/);
    expect(() => cleanUsdRates({ USD: 1, CNY: 0.5 })).toThrow(/implausible/);
  });

  it("normalises currency text from mail", () => {
    expect(normalizeCurrency("jpy")).toBe("JPY");
    expect(normalizeCurrency("円")).toBe("JPY");
    expect(normalizeCurrency("人民币")).toBe("CNY");
    expect(normalizeCurrency("RMB")).toBe("CNY");
    expect(normalizeCurrency("US$")).toBe("USD");
    expect(normalizeCurrency("")).toBeNull();
    expect(normalizeCurrency("金币")).toBeNull();
  });

  const rows: FxRow[] = [
    { day: "2026-03-02", source: "history", rates: { USD: "1", CNY: "7", JPY: "140" }, fetchedAt: new Date() },
    { day: "2026-03-06", source: "history", rates: { USD: "1", CNY: "7.2", JPY: "144" }, fetchedAt: new Date() },
    { day: "2026-03-09", source: "live", rates: { USD: "1", CNY: "7.5", JPY: "150", TWD: "32" }, fetchedAt: new Date() },
  ];

  it("picks the day, else the closest earlier, else the earliest later, else built-in", () => {
    expect(pickRates(rows, "2026-03-06", "JPY")).toMatchObject({ day: "2026-03-06", exact: true, source: "history" });
    expect(pickRates(rows, "2026-03-08", "JPY")).toMatchObject({ day: "2026-03-06", exact: false });
    expect(pickRates(rows, "2026-01-01", "JPY")).toMatchObject({ day: "2026-03-02", exact: false });
    // TWD only on the 9th: an earlier order borrows it.
    expect(pickRates(rows, "2026-03-03", "TWD")).toMatchObject({ day: "2026-03-09", source: "live" });
    expect(pickRates([], "2026-03-03", "JPY")).toMatchObject({ source: "builtin" });
    expect(pickRates([], "2026-03-03", "ZZZ")).toBeNull();
  });

  it("converts an amount to CNY at the order date's rate", () => {
    // 14400 JPY on 03-06: 14400 / 144 * 7.2 = 720
    expect(amountToCny(rows, "14400", "JPY", "2026-03-06")).toMatchObject({ cny: "720", rate: "0.05", rateDay: "2026-03-06" });
    expect(amountToCny(rows, 99.5, "CNY", "2026-03-06")).toMatchObject({ cny: "99.5", rate: "1", rateSource: "same" });
    expect(amountToCny(rows, null, "JPY", "2026-03-06")).toBeNull();
    expect(amountToCny(rows, "abc", "JPY", "2026-03-06")).toBeNull();
    expect(amountToCny(rows, "100", "金币", "2026-03-06")).toBeNull();
  });
});

describe("fx storage, refresh, history and the bill", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await db.delete(fxRates);
    resetFxMemory();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows the built-in snapshot when nothing is stored", async () => {
    const view = await latestRatesView(db);
    expect(view.source).toBe("builtin");
    expect(view.stale).toBe(true);
    expect(Number(view.rates.CNY)).toBeGreaterThan(1);
  });

  it("refresh: first upstream down → second upstream, stored as today's live rate", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.includes("open.er-api.com")) return jsonResponse({}, 503);
      return jsonResponse({ base: "USD", date: "2026-12-06", rates: USD(7.1, 155) });
    });
    const r = await refreshLatestRates(db);
    expect(r.upstream).toBe("api.exchangerate-api.com");
    expect(calls).toHaveLength(2);
    const view = await latestRatesView(db);
    expect(view).toMatchObject({ source: "live", day: shanghaiDay() });
    expect(view.rates.JPY).toBe("155");
  });

  it("refresh: all upstreams down → error, nothing stored; refreshIfStale never throws", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({}, 500));
    await expect(refreshLatestRates(db)).rejects.toThrow();
    expect(await loadFxIndex(db)).toHaveLength(0);
    const r = await refreshIfStale(db, { force: true });
    expect(r).toMatchObject({ refreshed: false, reason: "failed" });
  });

  it("refresh: implausible data is refused", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ result: "success", rates: USD(0.5, 150) }));
    await expect(refreshLatestRates(db)).rejects.toThrow(/implausible/);
  });

  it("refreshIfStale: off with FX_REFRESH=0; fresh quote not refetched", async () => {
    vi.stubEnv("FX_REFRESH", "0");
    expect(await refreshIfStale(db)).toMatchObject({ refreshed: false, reason: "disabled" });
    vi.stubEnv("FX_REFRESH", "1");
    await saveLiveRates(db, cleanUsdRates(USD(7.2, 150)), new Date());
    const fetchSpy = vi.fn(async () => jsonResponse({ result: "success", rates: USD(7.3, 151) }));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await refreshIfStale(db)).toMatchObject({ refreshed: false, reason: "fresh" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("history: backfills missing past days in one request, never today, never twice", async () => {
    vi.stubEnv("FX_REFRESH", "1");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return jsonResponse({
        base: "USD",
        rates: {
          "2026-02-27": { CNY: 7.0, JPY: 140 },
          "2026-03-02": { CNY: 7.1, JPY: 142 },
          "2026-03-03": { CNY: 7.2, JPY: 144 },
        },
      });
    });
    const r = await ensureHistory(db, ["2026-03-03", "2026-03-02", shanghaiDay(), "bad"]);
    expect(r.inserted).toBe(3);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("api.frankfurter.dev/v1/2026-02-26..2026-03-03?base=USD");
    // Stored days are not asked again; 03-01 is a Sunday, never asked at all.
    await ensureHistory(db, ["2026-03-01", "2026-03-03"]);
    expect(urls).toHaveLength(1);
    // A weekday with no ECB rate (holiday) is asked once per process.
    await ensureHistory(db, ["2026-03-04"]);
    await ensureHistory(db, ["2026-03-04"]);
    expect(urls).toHaveLength(2);
    const rows = await loadFxIndex(db);
    expect(rows.map((x) => x.day)).toEqual(["2026-02-27", "2026-03-02", "2026-03-03"]);
    expect(rows.every((x) => x.source === "history")).toBe(true);
  });

  it("shanghaiDay: fixed UTC+8, matches the Intl time zone", () => {
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
    for (const iso of ["2025-12-31T15:59:59Z", "2025-12-31T16:00:00Z", "2026-02-28T16:30:00Z", "2024-02-28T16:00:00Z", "1995-07-01T00:00:00Z"]) {
      expect(shanghaiDay(new Date(iso))).toBe(fmt.format(new Date(iso)));
    }
  });

  it("history: concurrent callers share one upstream request", async () => {
    vi.stubEnv("FX_REFRESH", "1");
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return jsonResponse({ rates: { "2026-05-04": { CNY: 7.1, JPY: 142 }, "2026-05-05": { CNY: 7.1, JPY: 143 } } });
    });
    const days = ["2026-05-04", "2026-05-05"];
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => ensureHistory(db, days)));
    expect(calls).toBe(1);
    expect(results.reduce((n, r) => n + r.inserted, 0)).toBe(2);
    expect((await loadFxIndex(db)).map((x) => x.day)).toEqual(days);
  });

  it("orders carry amountCny; the bill sums by month, platform and currency", async () => {
    await db.insert(fxRates).values([
      { day: "2026-03-02", source: "history", rates: { USD: "1", CNY: "7", JPY: "140", KRW: "1400" }, fetchedAt: new Date("2026-03-02T16:00:00Z") },
      { day: "2026-04-01", source: "history", rates: { USD: "1", CNY: "7.2", JPY: "144", KRW: "1440" }, fetchedAt: new Date("2026-04-01T16:00:00Z") },
    ]);
    resetFxMemory();
    const mk = (
      n: string,
      platform: string,
      orderedAt: string,
      currency: string | undefined,
      amount: string | undefined,
    ) => createOrder(db, { platform, orderNo: n, orderedAt, currency, amount });
    const a = await mk("BILL-1", "Amazon.co.jp", "2026-03-02T03:00:00Z", "JPY", "14000"); // 700
    await mk("BILL-2", "Amazon.co.jp", "2026-04-01T03:00:00Z", "JPY", "7200"); // 360
    await mk("BILL-3", "Gmarket", "2026-04-03T03:00:00Z", "KRW", "144000"); // 720 (04-01 rate)
    await mk("BILL-4", "淘宝", "2026-04-05T03:00:00Z", "CNY", "88.8");
    await mk("BILL-5", "淘宝", "2026-04-06T03:00:00Z", undefined, undefined); // no amount
    await mk("BILL-6", "Mercari", "2026-04-07T03:00:00Z", "金币", "5"); // unknown currency
    const cancelled = await mk("BILL-7", "Amazon.co.jp", "2026-04-08T03:00:00Z", "JPY", "99999");
    // Status is recomputed from packages on create; set it the way cancel ends.
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, cancelled.order!.id));
    await mk("BILL-8", "Amazon.com", "2025-12-20T03:00:00Z", "USD", "10");

    const listed = (await listOrders(db)).find((o) => o.orderNo === "BILL-1")!;
    expect(listed.amountCny).toMatchObject({ cny: "700", rateDay: "2026-03-02", exact: true });
    const detail = await getOrder(db, a.order!.id);
    expect(detail?.amountCny?.cny).toBe("700");

    const bill = await buildBill(db, { year: 2026, fetchHistory: false });
    expect(bill.years).toEqual([2026, 2025]);
    expect(bill.total).toMatchObject({ cny: "1868.8", counted: 4, uncounted: 2, cancelledExcluded: 1, approximate: 1, builtin: 0 });
    expect(bill.months.find((m) => m.month === "2026-03")).toEqual({ month: "2026-03", cny: "700", count: 1 });
    expect(bill.months.find((m) => m.month === "2026-04")).toEqual({ month: "2026-04", cny: "1168.8", count: 3 });
    expect(bill.months).toHaveLength(12);
    expect(bill.byPlatform[0]).toEqual({ platform: "Amazon.co.jp", cny: "1060", count: 2 });
    expect(bill.byCurrency.find((c) => c.currency === "JPY")).toEqual({ currency: "JPY", cny: "1060", count: 2, amount: "21200" });
    expect(bill.orders.find((o) => o.orderNo === "BILL-5")?.skipped).toBe("no_amount");
    expect(bill.orders.find((o) => o.orderNo === "BILL-6")?.skipped).toBe("unknown_currency");
    expect(bill.orders.some((o) => o.orderNo === "BILL-7")).toBe(false);
    expect(bill.orders.some((o) => o.orderNo === "BILL-8")).toBe(false);
    // Newest first.
    expect(bill.orders[0]?.day >= bill.orders[bill.orders.length - 1]!.day).toBe(true);

    const last = await buildBill(db, { year: 2025, fetchHistory: false });
    expect(last.total.counted).toBe(1);
    expect(last.orders[0]?.cny?.rateDay).toBe("2026-03-02"); // earliest later day
  });

  it("backfillOrderRates asks history only for foreign-currency order days", async () => {
    vi.stubEnv("FX_REFRESH", "1");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return jsonResponse({ rates: { "2026-03-02": { CNY: 7, JPY: 140 } } });
    });
    const r = await backfillOrderRates(db);
    expect(r.inserted).toBeGreaterThanOrEqual(1);
    expect(urls).toHaveLength(1);
    // 2025-12-20 (BILL-8) is a Saturday: not asked; the range starts at the first weekday order.
    expect(urls[0]).toMatch(/2026-02-2\d\.\.2026-04-0\d/);
  });
});
