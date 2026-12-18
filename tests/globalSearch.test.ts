/** v2.25.0 全局搜索：分组、排序、高亮、「第 i / n 条」。 */
import { describe, expect, it } from "vitest";
import type { Shipment } from "../src/types.ts";
import type { CalIndex, CalItem } from "../src/lib/calendarItems.ts";
import { flatHits, globalSearch, markParts, matchNav, MAX_MATCHES, SHOW_SHIPMENTS } from "../src/lib/globalSearch.ts";
import { presetCalendarDay, takeCalendarDay } from "../src/lib/calendarNav.ts";

const ship = (p: Partial<Shipment> & { id: string }): Shipment =>
  ({
    pageId: p.id,
    notionUrl: "",
    name: "",
    item: "",
    platform: "",
    orderId: "",
    carrier: "",
    trackingNo: "",
    status: "运输中",
    tone: "neutral",
    filterTag: "all",
    pct: 0,
    latest: "",
    eventAt: "",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...p,
  }) as Shipment;

const list = [
  ship({ id: "a", name: "Acme Sim Hub", trackingNo: "DEMO-INT-7730", carrier: "Demo Air", orderId: "PO-1", platform: "Demo Shop", eventAt: "2026-12-10T08:00:00Z", latest: "已交航发运" }),
  ship({ id: "b", name: "Demo 方向盘 Hub 版", trackingNo: "DEMO-INT-7712", carrier: "Demo Air", orderId: "PO-2", platform: "Demo Shop", eventAt: "2026-12-11T08:00:00Z" }),
  ship({ id: "c", name: "Demo 背包", trackingNo: "DEMO-CN-0001", carrier: "Demo Post", orderId: "PO-2", platform: "Demo Shop", remark: "给 Hub 配件" }),
  ship({ id: "d", name: "Kindle 阅读器", trackingNo: "DEMO-US-5519", carrier: "Demo UPS", orderId: "PO-3", platform: "Acme Mall" }),
];

describe("全局搜索", () => {
  it("ranks an exact tracking number first, then name prefix, name contains, other fields", () => {
    expect(globalSearch("demo-int-7730", list).shipments.map((h) => h.pageId)).toEqual(["a"]);
    expect(globalSearch("7730", list).shipments.map((h) => [h.pageId, h.rank])).toEqual([["a", 1]]);
    // 两个名字都只是「包含」：同档按最近物流（b 更新），备注里有的排最后
    const r = globalSearch("hub", list);
    expect(r.shipments.map((h) => h.pageId)).toEqual(["b", "a", "c"]);
    expect(r.shipmentTotal).toBe(3);
    expect(r.matchIds).toEqual(["b", "a", "c"]);
    expect(globalSearch("demo 方", list).shipments.map((h) => [h.pageId, h.rank])).toEqual([["b", 2]]);
    expect(globalSearch("acme", list).shipments.map((h) => h.pageId)).toEqual(["a", "d"]);
  });

  it("groups orders once per order number, with the package count", () => {
    const r = globalSearch("po-2", list);
    expect(r.orders).toEqual([{ kind: "order", key: "o:PO-2", orderNo: "PO-2", title: "Demo 方向盘 Hub 版", packages: 2, platform: "Demo Shop" }]);
    expect(globalSearch("背包", list).orders.map((o) => [o.orderNo, o.packages])).toEqual([["PO-2", 2]]);
  });

  it("finds calendar items near today, upcoming first", () => {
    const item = (key: string, day: string, title: string, pageId?: string): CalItem => ({ key, kind: "eta", day, time: "全天", tag: "预计送达", title, cell: title, minute: -1, pageId });
    const cal: CalIndex = {
      today: "2026-12-12",
      byDay: new Map([
        ["2026-12-01", [item("k1", "2026-12-01", "Hub 旧事项")]],
        ["2026-12-14", [item("k2", "2026-12-14", "Acme Sim Hub 预计送达", "a")]],
        ["2026-12-20", [item("k3", "2026-12-20", "Hub 对账")]],
        ["2027-06-01", [item("k4", "2027-06-01", "Hub 太远")]],
      ]),
    };
    expect(globalSearch("hub", list, cal).calendar.map((h) => h.day)).toEqual(["2026-12-14", "2026-12-20", "2026-12-01"]);
  });

  it("caps shown rows but counts every match", () => {
    const many = Array.from({ length: 70 }, (_, i) => ship({ id: `m${i}`, name: `Demo 零件 ${i}` }));
    const r = globalSearch("零件", many);
    expect(r.shipments).toHaveLength(SHOW_SHIPMENTS);
    expect(r.shipmentTotal).toBe(70);
    expect(r.matchIds).toHaveLength(MAX_MATCHES);
    expect(flatHits(r)).toHaveLength(SHOW_SHIPMENTS);
    expect(globalSearch("  ", many).shipments).toEqual([]);
  });

  it("marks every case-insensitive occurrence", () => {
    expect(markParts("Hub to hub", "HUB")).toEqual([
      { text: "Hub", hit: true },
      { text: " to ", hit: false },
      { text: "hub", hit: true },
    ]);
    expect(markParts("abc", "")).toEqual([{ text: "abc", hit: false }]);
  });

  it("walks the matches for the detail return bar", () => {
    expect(matchNav(["a", "b", "c"], "b")).toEqual({ index: 1, total: 3, prev: "a", next: "c" });
    expect(matchNav(["a", "b", "c"], "a")).toMatchObject({ prev: null, next: "b" });
    expect(matchNav(["a"], "x")).toMatchObject({ index: -1, next: null });
  });

  it("hands a day to the calendar once", () => {
    presetCalendarDay("2026-12-14");
    expect(takeCalendarDay()).toBe("2026-12-14");
    expect(takeCalendarDay()).toBeNull();
    presetCalendarDay("bad");
    expect(takeCalendarDay()).toBeNull();
  });
});
