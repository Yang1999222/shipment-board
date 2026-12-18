/** v2.21.0 送达估算页和运单详情三大段的文字、图表数据。 */
import { describe, expect, it } from "vitest";
import { basisLines, histogramBars, resultRange, segmentRange, type EstimateResult } from "../src/lib/estimatorApi.ts";
import { daysRange, phaseFill, phaseRemainText, phaseWidths, type EtaPhase } from "../src/lib/etaApi.ts";

const result = (over: Partial<EstimateResult> = {}): EstimateResult => ({
  ok: true,
  input: { origin: "Acme 特拉华仓", carrier: "Acme Express", domesticCarrier: null, shipDate: "2026-12-10" },
  basis: { used: ["origin", "carrier"], dropped: [], windowDays: 90, n: 42 },
  total: { n: 42, p25: 11, p50: 12, p75: 14 },
  from: "2026-12-21",
  likely: "2026-12-22",
  to: "2026-12-24",
  confidence: "good",
  histogram: [
    { days: 9, count: 2 },
    { days: 11, count: 7 },
    { days: 12, count: 12 },
    { days: 14, count: 5 },
  ],
  segments: [],
  ...over,
});

describe("送达估算 · 文字", () => {
  it("writes day ranges", () => {
    expect(daysRange({ p25: 2, p75: 3 })).toBe("2–3 天");
    expect(daysRange({ p25: 2, p75: 2 })).toBe("2 天");
    expect(daysRange({ p25: 0, p75: 0 })).toBe("不到 1 天");
    expect(daysRange(null)).toBe("");
    expect(segmentRange(null)).toBe("—");
    expect(resultRange(result(), 2026)).toBe("12 月 21 日 – 12 月 24 日");
  });

  it("says what the estimate is based on and what was relaxed", () => {
    expect(basisLines(result())).toEqual(["基于近 90 天 42 票同线路记录"]);
    expect(basisLines(result({ basis: { used: ["carrier"], dropped: ["domesticCarrier", "origin"], windowDays: null, n: 6 } }))).toEqual([
      "基于全部 6 票同线路记录",
      "同样国内段承运商、起运仓的记录不够 5 票，这一项没算进去",
      "近 90 天不够，用了更早的记录",
    ]);
    expect(basisLines(result({ basis: { used: [], dropped: [], windowDays: 90, n: 12 } }))[0]).toBe("基于近 90 天 12 票全部已签收的记录");
    expect(basisLines(result({ total: null }))[0]).toContain("不够 5 票");
  });

  it("fills gaps in the histogram and marks the range and the likeliest day", () => {
    const bars = histogramBars(result());
    expect(bars.map((b) => [b.days, b.count])).toEqual([[9, 2], [10, 0], [11, 7], [12, 12], [13, 0], [14, 5]]);
    expect(bars.filter((b) => b.inRange).map((b) => b.days)).toEqual([11, 12, 13, 14]);
    expect(bars.find((b) => b.likely)?.days).toBe(12);
    expect(histogramBars(result({ histogram: [] }))).toEqual([]);
  });
});

describe("运单详情 · 三大段", () => {
  const phases: EtaPhase[] = [
    { key: "warehouse", label: "入仓", status: "done", days: { n: 6, p25: 3, p50: 3, p75: 3 }, usedDays: null },
    { key: "intl", label: "国际与清关", status: "current", days: { n: 6, p25: 7, p50: 7, p75: 8 }, usedDays: 2 },
    { key: "domestic", label: "国内派送", status: "todo", days: { n: 6, p25: 2, p50: 2, p75: 2 }, usedDays: null },
  ];
  it("sizes and fills the bar", () => {
    expect(phaseWidths(phases)).toEqual([25, 58.3, 16.7]);
    expect(phaseWidths(phases.map((p) => ({ ...p, days: null })))).toEqual([33.3, 33.3, 33.3]);
    expect(phaseFill(phases[0]!)).toBe(1);
    expect(phaseFill(phases[1]!)).toBeCloseTo(2 / 7);
    expect(phaseFill({ ...phases[1]!, usedDays: 30 })).toBe(0.95);
    expect(phaseFill(phases[2]!)).toBe(0);
  });

  it("writes the remaining time per phase", () => {
    expect(phases.map(phaseRemainText)).toEqual(["已完成", "已用 2 天 / 通常 7–8 天", "约 2 天"]);
    expect(phaseRemainText({ ...phases[2]!, days: null })).toBe("暂无数据");
  });
});
