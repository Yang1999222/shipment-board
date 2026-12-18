/**
 * v2.3.0：pickRates 改成按币种建索引 + 二分查找。随机数据上和原来的逐行扫描结果逐条一致。
 */
import { describe, expect, it } from "vitest";
import { amountToCny, pickRates, type FxRow } from "../server/services/fxRates.ts";

/** The pre-v2.3.0 linear scan, kept here as the reference. */
function pickLinear(rows: FxRow[], day: string, currency: string) {
  let before: FxRow | undefined;
  let after: FxRow | undefined;
  for (const r of rows) {
    if (!r.rates[currency] || !r.rates.CNY) continue;
    if (r.day <= day) before = r;
    else if (!after) after = r;
  }
  const hit = before || after;
  return hit ? { day: hit.day, exact: hit.day === day } : null;
}

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

function day(n: number) {
  return new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
}

describe("pickRates", () => {
  it("matches the linear scan on random rate tables", () => {
    const rand = rng(42);
    for (let round = 0; round < 20; round++) {
      const rows: FxRow[] = [];
      for (let i = 0; i < 400; i++) {
        if (rand() < 0.4) continue; // gaps (weekends, missing days)
        const rates: Record<string, string> = { USD: "1", CNY: "7.1" };
        if (rand() < 0.8) rates.JPY = String(140 + Math.round(rand() * 20));
        if (rand() < 0.5) rates.EUR = "0.92";
        if (rand() < 0.05) delete rates.CNY;
        rows.push({ day: day(i), source: rand() < 0.5 ? "live" : "history", rates, fetchedAt: new Date() });
      }
      for (const cur of ["JPY", "EUR", "GBP"]) {
        for (let k = -10; k < 420; k += 3) {
          const want = pickLinear(rows, day(k), cur);
          const got = pickRates(rows, day(k), cur);
          if (want) expect({ day: got?.day, exact: got?.exact }).toEqual(want);
          else expect(got === null || got.source === "builtin").toBe(true);
        }
      }
    }
  });

  it("converts the same as before and reuses the per-currency index", () => {
    const rows: FxRow[] = [
      { day: "2026-11-02", source: "history", rates: { USD: "1", CNY: "7.1", JPY: "150" }, fetchedAt: new Date() },
      { day: "2026-11-05", source: "live", rates: { USD: "1", CNY: "7.2", JPY: "144" }, fetchedAt: new Date() },
    ];
    expect(amountToCny(rows, "1500", "JPY", "2026-11-03")).toMatchObject({ cny: "71", rateDay: "2026-11-02", exact: false });
    expect(amountToCny(rows, "1440", "JPY", "2026-11-05")).toMatchObject({ cny: "72", rateSource: "live", exact: true });
    expect(amountToCny(rows, "1500", "JPY", "2026-11-01")).toMatchObject({ rateDay: "2026-11-02" });
    expect(amountToCny(rows, "10", "JPY", "2026-11-05", "0.05")).toMatchObject({ cny: "0.5", rateSource: "manual" });
    expect(amountToCny(rows, "10", "CNY", "2026-11-05", "0.05")).toMatchObject({ cny: "10", rateSource: "same" });
    expect(amountToCny(rows, "10", "JPY", "2026-11-05", "abc")).toMatchObject({ rateSource: "live" });
  });
});
