/** 2026-12-27 到 2027-01-06 算天数、分月、分年、分周的，和表格里没写年份的日期。 */
import { describe, expect } from "vitest";
import { estimateFromSamples } from "../server/services/estimator.ts";
import { shanghaiDay } from "../server/services/eta.ts";
import { defaultSyncSchedule, nextSyncAt } from "../server/services/syncSchedule.ts";
import { currentSlot, dueSlots, isoWeek } from "../shared/domain/aiSummary.ts";
import { overdueDays } from "../shared/domain/arrival.ts";
import { staleHours } from "../shared/domain/packageLight.ts";
import { readTime, shanghaiDayOf } from "../shared/domain/salesImport.ts";
import { dayDiff } from "../shared/domain/stock.ts";
import { periodRange } from "../shared/domain/stockInsights.ts";
import { freeDeadline } from "../src/domain/consolidationPreview.ts";
import { presetWindow, windowDays, windowLabel } from "../src/domain/mailWindow.ts";
import { checkOrderFields } from "../src/domain/orderInput.ts";
import { bj, everywhere } from "./everywhere.ts";

describe("算天数的", () => {
  everywhere("逾期、免仓期、停更、日期差", () => {
    // 预计 12-31：北京 1-1 零点起算过了 1 天
    const late = (now: string) => overdueDays("2026-12-31", shanghaiDay(bj(now).getTime()));
    expect(["2026-12-30 12:00", "2026-12-31 23:59", "2027-01-01 00:00", "2027-01-01 07:59", "2027-01-03 12:00"].map(late)).toEqual([0, 0, 1, 1, 3]);
    expect(dayDiff("2026-12-30", "2027-01-03")).toBe(4);
    // 12-28 入仓、免费 5 天：1-2 到期
    const free = (now: string) => freeDeadline({ inboundAt: bj("2026-12-28 12:00").toISOString(), warehouse: { id: "w", code: "W", name: "演示仓", freeDays: 5 } }, bj(now).getTime());
    expect(["2026-12-31 23:59", "2027-01-01 00:00", "2027-01-02 23:59", "2027-01-03 00:00"].map(free)).toEqual([
      { day: "2027-01-02", daysLeft: 2 }, { day: "2027-01-02", daysLeft: 1 }, { day: "2027-01-02", daysLeft: 0 }, { day: "2027-01-02", daysLeft: -1 },
    ]);
    const quiet = (now: string) => staleHours({ stage: "in_transit", trackingNo: "DEMO-1", lastEventAt: bj("2026-12-30 10:00").toISOString() }, bj(now).getTime(), 72 * 3_600_000);
    expect(["2027-01-02 09:59", "2027-01-02 10:00", "2027-01-03 10:00"].map(quiet)).toEqual([null, 72, 96]);
  });

  everywhere("估算到货、按天归月归年、周数、定时", () => {
    const samples = [5, 5, 5, 5, 5].map((total) => ({ total, endAt: bj("2026-12-20 12:00").getTime(), origin: null, carrier: null, domesticCarrier: null, segments: {} }));
    expect(estimateFromSamples(samples as never, { shipDate: "2026-12-29" } as never, bj("2026-12-30 12:00").getTime())).toMatchObject({ likely: "2027-01-03" });
    // 不填发货日：北京 1-1 凌晨就是 1-1
    expect(estimateFromSamples(samples as never, {} as never, bj("2027-01-01 02:00").getTime())).toMatchObject({ input: { shipDate: "2027-01-01" }, likely: "2027-01-06" });
    expect(periodRange("last_month", "2027-01-01")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodRange("last_year", "2027-01-01")).toMatchObject({ from: "2026-01-01", to: "2026-12-31" });
    expect(periodRange("this_year", "2026-12-31")).toMatchObject({ from: "2026-01-01", to: "2026-12-31" });
    expect(["2026-12-27", "2026-12-28", "2027-01-03", "2027-01-04"].map(isoWeek)).toEqual(["2026-W52", "2026-W53", "2026-W53", "2027-W01"]);
    expect(currentSlot("daily", bj("2027-01-01 09:00").getTime())).toMatchObject({ period: "2027-01-01", from: "2026-12-31" });
    expect(currentSlot("weekly", bj("2027-01-04 09:00").getTime())).toMatchObject({ period: "2026-W53", from: "2026-12-28", to: "2027-01-03" });
    expect(dueSlots(bj("2027-01-01 07:00").getTime(), { daily: true, weekly: false })).toEqual([]);
    const cfg = { ...defaultSyncSchedule(), mode: "times" as const, times: ["08:00"] };
    const last = bj("2026-12-31 08:01").getTime();
    expect(nextSyncAt(cfg, last, last)).toBe(bj("2027-01-01 08:00").getTime());
    expect(shanghaiDayOf(readTime("2027-01-01 00:10")!)).toBe("2027-01-01");
  });

  everywhere("拉信的日期范围跨年：天数对，写明年份", () => {
    const now = bj("2027-01-02 09:00").getTime();
    const w = presetWindow("7d", now)!;
    expect(w.from.slice(0, 10)).toBe("2026-12-27");
    expect(windowDays(w)).toBe(7);
    expect(windowLabel(w, now)).toContain("2026 年 12月27日");
    expect(windowLabel(w, now)).toContain("2027 年 1月2日");
    expect(presetWindow("month", bj("2027-01-01 00:30").getTime())!.from.slice(0, 10)).toBe("2027-01-01");
  });
});

describe("表格里没写年份的日期", () => {
  everywhere("订单表、成交表都说看不懂，不猜年份", () => {
    for (const raw of ["12-31", "12/31", "12月31日", "31-Dec", "1.2"]) {
      expect(checkOrderFields({ orderedAt: raw }), raw).toMatchObject({ ok: false, field: "orderedAt" });
      expect(readTime(raw), raw).toBeUndefined();
    }
    expect(checkOrderFields({ orderedAt: "2026-12-31" })).toMatchObject({ ok: true, orderedAt: "2026-12-30T16:00:00.000Z" });
  });
});
