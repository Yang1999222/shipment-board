import { describe, expect, it } from "vitest";
import {
  formatEventClock,
  formatRelativeEventAt,
  groupRecentUpdatesByDay,
  pickRecentUpdateCta,
  pickRecentUpdates,
  recentEventTitle,
} from "../src/lib/recentUpdates.ts";
import type { Shipment } from "../src/types.ts";

function row(
  partial: Partial<Shipment> & Pick<Shipment, "id" | "name" | "eventAt">,
): Shipment {
  return {
    pageId: partial.id,
    notionUrl: "",
    item: partial.name,
    platform: "Amazon.co.jp",
    orderId: "",
    carrier: "ECMS",
    trackingNo: "ESECMJ1",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 55,
    latest: "在途",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

describe("pickRecentUpdates", () => {
  it("orders by eventAt desc and respects limit", () => {
    const got = pickRecentUpdates(
      [
        row({ id: "a", name: "旧", eventAt: "2026-11-01T00:00:00.000Z", latest: "旧动态" }),
        row({ id: "b", name: "新", eventAt: "2026-11-30T00:00:00.000Z", latest: "新动态" }),
        row({ id: "c", name: "中", eventAt: "2026-11-15T00:00:00.000Z", latest: "中动态" }),
      ],
      2,
    );
    expect(got.map((x) => x.id)).toEqual(["b", "c"]);
    expect(got[0]?.cta.label).toBe("查看运单");
  });
});

describe("groupRecentUpdatesByDay", () => {
  it("buckets into 今天 / 昨天 labels", () => {
    const now = Date.parse("2026-12-08T08:00:00.000Z");
    const items = pickRecentUpdates(
      [
        row({
          id: "t",
          name: "今",
          eventAt: "2026-12-08T04:00:00.000Z",
          latest: "今日更新",
          trackingNo: "DEMO-INT-6083",
        }),
        row({
          id: "y",
          name: "昨",
          eventAt: "2026-12-07T10:00:00.000Z",
          latest: "昨日更新",
          tone: "warning",
        }),
      ],
      8,
    );
    const groups = groupRecentUpdatesByDay(items, now);
    expect(groups[0]?.label.startsWith("今天")).toBe(true);
    expect(groups[1]?.label.startsWith("昨天")).toBe(true);
    expect(groups[0]?.items).toHaveLength(1);
  });
});

describe("recentEventTitle", () => {
  it("maps stale customs and verify events to Stitch headlines", () => {
    expect(
      recentEventTitle({
        latest: "进口清关处理中 · 77 小时未更新",
        status: "运输中",
        item: "Fitbit",
        name: "Fitbit",
      }),
    ).toBe("检测到清关轨迹停更超过 48 小时");
    expect(
      recentEventTitle({
        latest: "国内段单号已核实",
        status: "运输中",
        item: "x",
        name: "x",
      }),
    ).toBe("国内段单号已核实");
  });
});

describe("pickRecentUpdateCta", () => {
  it("maps stale / review / done to Stitch CTAs", () => {
    expect(pickRecentUpdateCta({ status: "运输中", tone: "warning", filterTag: "watch", latest: "停更 48 小时" }).label).toBe(
      "查看检测",
    );
    expect(pickRecentUpdateCta({ status: "待核实", tone: "accent", filterTag: "active", latest: "运费差异" }).label).toBe(
      "去核实",
    );
    expect(pickRecentUpdateCta({ status: "已签收", tone: "success", filterTag: "done", latest: "签收" }).label).toBe(
      "查看清单",
    );
  });
});

describe("formatEventClock", () => {
  it("formats Asia/Shanghai HH:mm", () => {
    expect(formatEventClock("2026-12-08T04:36:00.000Z")).toMatch(/^\d{2}:\d{2}$/);
  });
});

describe("formatRelativeEventAt", () => {
  it("renders relative Chinese labels", () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    expect(formatRelativeEventAt("2026-11-30T11:30:00.000Z", now)).toBe(
      "30 分钟前",
    );
    expect(formatRelativeEventAt("2026-11-29T12:00:00.000Z", now)).toBe(
      "1 天前",
    );
  });
});
