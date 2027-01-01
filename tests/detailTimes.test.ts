import { describe, expect, it } from "vitest";
import { etaCountdown, gapText, groupTimeline, mdTime, weekdayOfDay, sameWords } from "../src/lib/detailTimes.ts";

const H = 3_600_000;
// 2026-12-15 周二 10:00 北京时间
const NOW = Date.parse("2026-12-15T02:00:00Z");

describe("detailTimes", () => {
  it("weekday and Beijing month-day time", () => {
    expect(weekdayOfDay("2026-12-11")).toBe("周五");
    expect(weekdayOfDay("2026-12-13")).toBe("周日");
    expect(weekdayOfDay("bad")).toBe("");
    // 2026-12-10 18:40Z = 12-11 02:40 北京时间（跨日）
    expect(mdTime("2026-12-10T18:40:00Z", NOW)).toBe("12-11 02:40");
    expect(mdTime("")).toBe("");
  });

  it("gap between two events", () => {
    const t = Date.parse("2026-12-11T00:40:00Z");
    expect(gapText(t, t - 30 * H)).toBe("间隔 1 天 6 小时");
    expect(gapText(t, t - 48 * H)).toBe("间隔 2 天");
    expect(gapText(t, t - 3 * H - 20 * 60_000)).toBe("间隔 3 小时 20 分钟");
    expect(gapText(t, t - 7 * H - 20 * 60_000)).toBe("间隔 7 小时");
    expect(gapText(t, t - 25 * 60_000)).toBe("间隔 25 分钟");
    expect(gapText(t, t)).toBe("间隔不到 1 分钟");
  });

  it("ETA countdown by Beijing calendar day", () => {
    expect(etaCountdown("2026-12-21", NOW)).toBe("还剩 6 天");
    expect(etaCountdown("2026-12-15", NOW)).toBe("就是今天");
    expect(etaCountdown("2026-12-13", NOW)).toBe("已过 2 天");
    // 北京时间 12-15 23:30（UTC 还是 15 号 15:30）：明天算还剩 1 天
    expect(etaCountdown("2026-12-16", Date.parse("2026-12-15T15:30:00Z"))).toBe("还剩 1 天");
    // 北京时间已经是 12-16 00:30（UTC 还是 15 号）：今天就是 16 号
    expect(etaCountdown("2026-12-16", Date.parse("2026-12-15T16:30:00Z"))).toBe("就是今天");
    expect(etaCountdown("", NOW)).toBe("");
  });

  it("groups a newest-first timeline by Beijing day with gaps", () => {
    const rows = [
      { key: "a", title: "进口清关处理中", occurredAt: "2026-12-11T00:40:00Z", place: null, raw: null }, // 12-11 08:40
      { key: "b", title: "抵达口岸", occurredAt: "2026-12-10T18:40:00Z", place: null, raw: null }, // 12-11 02:40
      { key: "c", title: "离港", occurredAt: "2026-12-09T18:40:00Z", place: null, raw: null }, // 12-10 02:40
      { key: "d", title: "没有时间", occurredAt: "", place: null, raw: null },
    ];
    const days = groupTimeline(rows, NOW);
    expect(days.map((d) => d.label)).toEqual(["12-11 周五", "12-10 周四", "时间不详"]);
    expect(days[0]!.rows.map((r) => r.time)).toEqual(["08:40", "02:40"]);
    expect(days[0]!.rows[0]!.gapToOlder).toBe("间隔 6 小时");
    expect(days[0]!.rows[1]!.gapToOlder).toBe("间隔 1 天");
    // 最后一条有时间的轨迹后面是没时间的：不写间隔
    expect(days[1]!.rows[0]!.gapToOlder).toBe("");
    expect(days[2]!.rows[0]!.time).toBe("--:--");
    expect(groupTimeline([], NOW)).toEqual([]);
  });
});

describe("sameWords（v3.14.0）", () => {
  it("标题只比原文多了个地方，就不用再写一遍原文", () => {
    expect(sameWords("Handed over to the carrier", "Handed over to the carrier（Shanghai City）")).toBe(true);
    expect(sameWords("Handed over to the carrier", "Handed over to the carrier")).toBe(true);
    expect(sameWords("Handed over to the carrier · Shanghai · 备注", "Handed over to the carrier（Shanghai City）")).toBe(false);
    expect(sameWords("Handed over", "Handed over to the carrier（Shanghai City）")).toBe(false);
  });
});
