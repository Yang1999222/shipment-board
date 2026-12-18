/** v2.34.0 邮件拉取范围 · 日历选择：快捷范围、90 天上限、分次拉取、文字。 */
import { describe, expect, it } from "vitest";
import {
  addDays,
  checkWindow,
  dayDiff,
  lastDaysWindow,
  lastEndDay,
  monthGrid,
  presetWindow,
  shDay,
  shMs,
  shLocal,
  splitWindow,
  windowDays,
  windowLabel,
  windowShort,
} from "../src/domain/mailWindow.ts";

// 2026-12-11 09:30 Shanghai.
const NOW = Date.UTC(2026, 11, 11, 1, 30);

describe("邮件拉取范围 · 日期", () => {
  it("reads and writes Shanghai wall-clock times", () => {
    expect(shLocal(NOW)).toBe("2026-12-11T09:30");
    expect(shDay(Date.UTC(2026, 11, 10, 16, 0))).toBe("2026-12-11");
    expect(shMs("2026-12-11T09:30")).toBe(NOW);
    expect(shMs("2026-12-11")).toBe(Date.UTC(2026, 11, 10, 16, 0));
    expect(shMs("2026-02-30T00:00")).toBeNull();
    expect(shMs("12/11")).toBeNull();
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(dayDiff("2026-11-30", "2026-12-11")).toBe(11);
  });

  it("turns the quick ranges into windows", () => {
    expect(presetWindow("today", NOW)).toEqual({ from: "2026-12-11T00:00", to: "2026-12-11T23:59" });
    expect(presetWindow("3d", NOW)).toEqual({ from: "2026-12-09T00:00", to: "2026-12-11T23:59" });
    expect(presetWindow("7d", NOW)?.from).toBe("2026-12-05T00:00");
    expect(presetWindow("30d", NOW)?.from).toBe("2026-11-12T00:00");
    expect(presetWindow("month", NOW)).toEqual({ from: "2026-12-01T00:00", to: "2026-12-11T23:59" });
    expect(presetWindow("since_last", NOW)).toBeNull();
    expect(presetWindow("custom", NOW)).toBeNull();
    expect(windowDays(presetWindow("month", NOW)!)).toBe(11);
  });

  it("allows at most 90 days, no future day and no reversed range", () => {
    const ok = checkWindow({ from: "2026-12-01T00:00", to: "2026-12-11T23:59" }, NOW);
    expect(ok).toMatchObject({ ok: true, days: 11 });
    // The end stops at now.
    expect(ok.ok && ok.toMs).toBe(NOW);
    expect(checkWindow({ from: "2026-09-13T00:00", to: "2026-12-11T23:59" }, NOW)).toMatchObject({ ok: true, days: 90 });
    expect(checkWindow({ from: "2026-09-12T00:00", to: "2026-12-11T23:59" }, NOW)).toMatchObject({
      ok: false,
      reason: "too_long",
      days: 91,
    });
    const long = checkWindow({ from: "2026-08-20T00:00", to: "2026-12-11T23:59" }, NOW);
    expect(long).toMatchObject({ ok: false, reason: "too_long", days: 114, message: "所选范围 114 天，超过 90 天上限" });
    expect(checkWindow({ from: "2026-12-01T00:00", to: "2026-12-12T23:59" }, NOW)).toMatchObject({ ok: false, reason: "future" });
    expect(checkWindow({ from: "2026-12-05T10:00", to: "2026-12-05T09:00" }, NOW)).toMatchObject({ ok: false, reason: "order" });
    expect(checkWindow({ from: "bad", to: "2026-12-05T09:00" }, NOW)).toMatchObject({ ok: false, reason: "invalid" });
    expect(checkWindow(null, NOW)).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("offers 改为最近 90 天 and 分两次拉取", () => {
    const w = { from: "2026-08-20T00:00", to: "2026-12-11T23:59" };
    const fix = lastDaysWindow(w);
    expect(fix).toEqual({ from: "2026-09-13T00:00", to: "2026-12-11T23:59" });
    expect(windowShort(fix)).toBe("9/13 – 12/11");
    const parts = splitWindow(w);
    expect(parts).toEqual([
      { from: "2026-08-20T00:00", to: "2026-11-17T23:59" },
      { from: "2026-11-18T00:00", to: "2026-12-11T23:59" },
    ]);
    for (const p of parts) expect(checkWindow(p, NOW).ok).toBe(true);
    expect(splitWindow({ from: "2026-12-01T08:00", to: "2026-12-11T23:59" })).toEqual([{ from: "2026-12-01T08:00", to: "2026-12-11T23:59" }]);
    expect(splitWindow({ from: "2026-01-01T00:00", to: "2026-12-11T23:59" })).toHaveLength(4);
    // The last day a range from 8/20 may end on is 11/17; from 12/1 it is today.
    expect(lastEndDay("2026-08-20", "2026-12-11")).toBe("2026-11-17");
    expect(lastEndDay("2026-12-01", "2026-12-11")).toBe("2026-12-11");
  });

  it("writes the labels", () => {
    expect(windowLabel({ from: "2026-12-01T00:00", to: "2026-12-11T23:59" }, NOW)).toBe("12月1日 – 12月11日 · 11 天");
    expect(windowLabel({ from: "2026-12-11T00:00", to: "2026-12-11T23:59" }, NOW)).toBe("12月11日 · 1 天");
    expect(windowLabel({ from: "2026-12-01T08:30", to: "2026-12-11T23:59" }, NOW)).toBe("12月1日 08:30 – 12月11日 · 11 天");
    expect(windowLabel({ from: "2025-12-20T00:00", to: "2026-01-05T23:59" }, NOW)).toBe("2025 年 12月20日 – 2026 年 1月5日 · 17 天");
    expect(windowShort({ from: "2026-12-11T00:00", to: "2026-12-11T23:59" })).toBe("12/11");
  });

  it("lays out a month, Monday first", () => {
    const dec = monthGrid(2026, 12);
    // 2026-12-01 is a Tuesday.
    expect(dec[0]).toBeNull();
    expect(dec[1]).toBe("2026-12-01");
    expect(dec.filter(Boolean)).toHaveLength(31);
    const feb = monthGrid(2027, 2);
    expect(feb.filter(Boolean)).toHaveLength(28);
  });
});
