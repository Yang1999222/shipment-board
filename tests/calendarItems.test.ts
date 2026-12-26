import { describe, expect, it } from "vitest";
import {
  CAL_KINDS,
  buildCalendarIndex,
  dayHeading,
  daysInMonthWithItems,
  itemsOn,
  monthCounts,
  monthGrid,
  shiftMonth,
  shiftDay,
  weekCounts,
  weekDays,
  weekLabel,
  weekStart,
  type CalIndex,
  type CalItem,
} from "../src/lib/calendarItems.ts";
import type { Shipment } from "../src/types.ts";
import type { ApiTask } from "../src/lib/tasksApi.ts";
import type { ApiReviewItem } from "../src/lib/reviewApi.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";

// 2026-12-08 12:00 in Shanghai
const NOW = Date.parse("2026-12-08T04:00:00Z");

function ship(id: string, over: Partial<Shipment> = {}): Shipment {
  return {
    id,
    pageId: id,
    notionUrl: "",
    name: `Acme 手环 ${id}`,
    item: `Acme 手环 ${id}`,
    platform: "Acme Shop",
    orderId: `ACME-${id}`,
    carrier: "UPS",
    trackingNo: "1Z999AA10123456784",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 50,
    latest: "转运仓出库",
    eventAt: "2026-12-07T02:30:00Z",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...over,
  };
}

const all = new Set(CAL_KINDS.map((k) => k.kind));

describe("calendar index", () => {
  it("puts each kind on the right Shanghai day", () => {
    const tasks: ApiTask[] = [
      { id: "t1", type: "manual", title: "联系转运商", objectType: null, objectId: null, dueAt: "2026-12-08T02:30:00Z", status: "open", source: "manual", sourceRecordId: null, createdAt: "2026-12-01T00:00:00Z", completedAt: null },
      { id: "t2", type: "manual", title: "逾期的", objectType: null, objectId: null, dueAt: "2026-12-05T01:00:00Z", status: "open", source: "manual", sourceRecordId: null, createdAt: "2026-12-01T00:00:00Z", completedAt: null },
      { id: "t3", type: "manual", title: "已完成", objectType: null, objectId: null, dueAt: "2026-12-09T01:00:00Z", status: "done", source: "manual", sourceRecordId: null, createdAt: "2026-12-01T00:00:00Z", completedAt: null },
    ];
    const reviews: ApiReviewItem[] = [
      { id: "r1", reason: "x", candidates: null, proposed: { trackingNo: "1234567890" }, sourceRecordId: null, status: "open", resolution: null, resolvedBy: null, resolvedAt: null, createdAt: "2026-12-06T03:00:00Z" },
      { id: "r2", reason: "x", candidates: null, proposed: {}, sourceRecordId: null, status: "resolved", resolution: null, resolvedBy: null, resolvedAt: null, createdAt: "2026-12-06T03:00:00Z" },
    ];
    const orders = [
      { id: "o1", platform: "Acme Shop", orderNo: "ACME-4912", orderedAt: "2026-12-07T17:00:00Z", currency: "USD", amount: "24.5000", status: "运输中", createdAt: "2026-12-07T17:00:00Z", amountCny: { cny: "173.95", rate: "7.1", rateDay: "2026-12-07", rateSource: "history", exact: true } },
      { id: "o2", platform: "Acme Shop", orderNo: "ACME-1", orderedAt: "2026-12-01T00:00:00Z", currency: "USD", amount: "1", status: "已取消", createdAt: "2026-12-01T00:00:00Z" },
      { id: "o3", platform: "Acme Shop", orderNo: "ACME-5", orderedAt: null, currency: "USD", amount: "3", status: "运输中", createdAt: "2026-12-08T01:00:00Z" },
    ] as unknown as ApiOrder[];
    const idx = buildCalendarIndex({
      shipments: [
        ship("a", { eta: "2026-12-14" }),
        ship("b", { eta: "2026-12-11", status: "已签收", filterTag: "done", packageStage: "delivered", latest: "已签收", eventAt: "2026-12-08T01:00:00Z" }),
        ship("c", { latest: "清关中", eventAt: "2026-11-30T00:00:00Z" }),
      ],
      tasks,
      reviewItems: reviews,
      orders,
      nowMs: NOW,
    });
    expect(idx.today).toBe("2026-12-08");
    expect(itemsOn(idx, "2026-12-14", all).map((i) => [i.kind, i.tag, i.forecast])).toEqual([["eta", "预计送达", true]]);
    // delivered: no forecast, but the 签收 event is on its day
    expect(itemsOn(idx, "2026-12-11", all)).toEqual([]);
    const today = itemsOn(idx, "2026-12-08", all);
    // follow → tasks (all-day first, then by time) → logistics → fee
    expect(today.map((i) => i.key)).toEqual(["follow:c", "task:t2", "task:t1", "ev:b", "fee:o1", "fee:o3"]);
    expect(today.find((i) => i.key === "follow:c")?.title).toBe("停更 8 天");
    expect(today.find((i) => i.key === "task:t2")).toMatchObject({ tag: "逾期", time: "逾期 3 天" });
    expect(today.find((i) => i.key === "task:t1")).toMatchObject({ time: "10:30" });
    expect(today.find((i) => i.key === "ev:b")?.tag).toBe("已签收");
    expect(itemsOn(idx, "2026-12-07", all).map((i) => i.key)).toEqual(["ev:a"]);
    // order placed 2026-12-07T17:00Z = 12-08 01:00 in Shanghai
    expect(today.find((i) => i.key === "fee:o1")).toMatchObject({ title: "ACME-4912 · USD 24.5 · ≈ ¥173.95" });
    expect(today.find((i) => i.key === "fee:o3")).toMatchObject({ title: "ACME-5 · USD 3 · 录入那天" });
    expect(itemsOn(idx, "2026-12-08", new Set(["fee"] as const)).map((i) => i.key)).toEqual(["fee:o1", "fee:o3"]);
    expect(itemsOn(idx, "2026-11-30", all).map((i) => i.key)).toEqual(["ev:c"]);
    expect(itemsOn(idx, "2026-12-06", all).map((i) => i.key)).toEqual(["review:r1"]);
    expect([...idx.byDay.values()].flat().some((i) => i.key === "fee:o2" || i.key === "review:r2" || i.key === "task:t3")).toBe(false);

    const counts = monthCounts(idx, "2026-12");
    expect(counts.task).toBe(2);
    expect(counts.review).toBe(1);
    expect(daysInMonthWithItems(idx, "2026-12")[0]).toBe("2026-12-06");
    expect(itemsOn(idx, "2026-12-08", new Set(["task"] as const)).every((i) => i.kind === "task")).toBe(true);
  });

  it("builds Monday-first month grids", () => {
    const dec = monthGrid("2026-12"); // starts on a Tuesday, 31 days
    expect(dec).toHaveLength(5);
    expect(dec[0]![0]).toMatchObject({ day: "2026-11-30", inMonth: false });
    expect(dec[0]![1]).toMatchObject({ day: "2026-12-01", inMonth: true, date: 1 });
    expect(dec[0]![5]!.weekend).toBe(true);
    expect(dec[4]![6]!.day).toBe("2027-01-03");
    expect(monthGrid("2027-02")).toHaveLength(4); // Feb 2027 starts on a Monday, 28 days
    expect(monthGrid("2026-02")).toHaveLength(5); // Feb 2026 starts on a Sunday
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(dayHeading("2026-12-08")).toBe("12 月 8 日 周二");
  });
});

describe("周视图（v2.61.0）", () => {
  it("周一开头：任何一天都落到它那周的周一，周日也算上一周", () => {
    expect(weekStart("2026-12-08")).toBe("2026-12-07"); // 周二
    expect(weekStart("2026-12-07")).toBe("2026-12-07"); // 周一
    expect(weekStart("2026-12-13")).toBe("2026-12-07"); // 周日
    expect(weekStart("2027-01-01")).toBe("2026-12-28"); // 跨年
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2024-03-01", -1)).toBe("2024-02-29");
  });

  it("7 天、周六周日标周末", () => {
    const d = weekDays("2026-11-30");
    expect(d.map((c) => c.day)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(d.map((c) => c.weekend)).toEqual([false, false, false, false, false, true, true]);
  });

  it("标题：同月、跨月、跨年", () => {
    expect(weekLabel("2026-12-14", "2026-12-17")).toBe("12 月 14 日 – 20 日");
    expect(weekLabel("2026-11-30", "2026-12-17")).toBe("11 月 30 日 – 12 月 6 日");
    expect(weekLabel("2026-12-28", "2026-12-17")).toBe("2026 年 12 月 28 日 – 2027 年 1 月 3 日");
    expect(weekLabel("2027-01-04", "2026-12-17")).toBe("2027 年 1 月 4 日 – 10 日");
  });

  it("按周数各类事项，不算这周以外的", () => {
    const item = (day: string, kind: CalItem["kind"]): CalItem => ({ key: `${day}-${kind}`, kind, day, time: "全天", tag: "", title: "", cell: "", minute: -1 });
    const index: CalIndex = {
      today: "2026-12-17",
      byDay: new Map([
        ["2026-12-13", [item("2026-12-13", "task")]],
        ["2026-12-14", [item("2026-12-14", "task"), item("2026-12-14", "eta")]],
        ["2026-12-20", [item("2026-12-20", "follow")]],
        ["2026-12-21", [item("2026-12-21", "fee")]],
      ]),
    };
    expect(weekCounts(index, "2026-12-14")).toEqual({ eta: 1, follow: 1, task: 1, review: 0, fee: 0 });
  });
});
