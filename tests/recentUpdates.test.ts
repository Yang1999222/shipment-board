import { describe, expect, it } from "vitest";
import {
  formatEventClock,
  formatRelativeEventAt,
  groupRecentUpdatesByDay,
  pickRecentUpdateCta,
  pickRecentUpdates,
  recentEventTitle,
  recentUpdateItem,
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
      Date.parse("2026-11-30T12:00:00.000Z"),
    );
    expect(got.map((x) => x.id)).toEqual(["b", "c"]);
    expect(got.map((x) => x.cta.label)).toEqual(["查看运单", "查看检测"]); // 第二条 15 天没动了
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
  const now = Date.parse("2026-12-08T08:00:00.000Z");
  const customs = row({ id: "c", name: "DEMO 手环", eventAt: "2026-12-05T08:00:00.000Z", packageStage: "in_transit", packageLatest: "进口清关处理中", latest: "进口清关处理中" });

  it("清关停更照包裹自己的时间算，不看字里有没有「小时」", () => {
    expect(recentEventTitle(customs, now)).toBe("检测到清关轨迹停更超过 48 小时");
    expect(recentEventTitle({ ...customs, eventAt: "2026-12-08T04:00:00.000Z", latest: "预计 4 小时后完成进口清关" }, now)).toBe("预计 4 小时后完成进口清关");
    // 刚换了单号，重新算 48 小时
    expect(recentEventTitle({ ...customs, trackingSince: "2026-12-08T01:00:00.000Z" }, now)).toBe("进口清关处理中");
    expect(recentEventTitle(row({ id: "v", name: "x", eventAt: "2026-12-08T04:00:00.000Z", latest: "国内段单号已核实" }), now)).toBe("国内段单号已核实");
    // 还没核实、没回传的不能写成「已核实」；订单「待核实」不等于运费待核实
    const fresh = (p: Partial<Shipment>) => recentEventTitle(row({ id: "w", name: "x", eventAt: "2026-12-08T04:00:00.000Z", ...p }), now);
    expect(fresh({ latest: "国内单号待回传" })).toBe("国内单号待回传");
    expect(fresh({ latest: "国内段单号待核实" })).not.toBe("国内段单号已核实");
    expect(fresh({ latest: "航班已起飞", status: "待核实" })).toBe("航班已起飞");
  });

  it("页面开着，过了 48 小时标题和按钮自己变", () => {
    const at = (h: number) => recentUpdateItem(customs, Date.parse(customs.eventAt) + h * 3_600_000);
    expect([at(47).title, at(47).cta.label]).toEqual(["进口清关处理中", "查看运单"]);
    expect([at(48).title, at(48).cta.label]).toEqual(["检测到清关轨迹停更超过 48 小时", "查看检测"]);
  });
});

describe("pickRecentUpdateCta", () => {
  it("maps stale / review / done to Stitch CTAs", () => {
    const now = Date.parse("2026-12-08T08:00:00.000Z");
    const cta = (p: Partial<Shipment>) => pickRecentUpdateCta(row({ id: "a", name: "a", eventAt: "2026-12-08T04:00:00.000Z", ...p }), now).label;
    expect(cta({ tone: "warning", filterTag: "watch", latest: "停更 48 小时" })).toBe("查看检测");
    expect(cta({ eventAt: "2026-12-05T04:00:00.000Z" })).toBe("查看检测");
    expect(cta({ status: "待核实", latest: "运费差异" })).toBe("去核实");
    expect(cta({ status: "已签收", tone: "success", filterTag: "done", latest: "签收" })).toBe("查看清单");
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
