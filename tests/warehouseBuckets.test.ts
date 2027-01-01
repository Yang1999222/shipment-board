/** v2.65.0 转运仓库 ↔ 我的转运：已入仓 / 待入仓 / 已出库分组、人民币合计、免费期、迷你进度。 */
import { describe, expect, it } from "vitest";
import type { ForwardingData } from "../src/lib/forwardingApi.ts";
import {
  bucketsByWarehouse,
  cnyText,
  cnyTotal,
  freeDaysLeft,
  inboundDayLabel,
  miniStepIndex,
  shortTime,
  type Warehouse,
} from "../src/lib/warehousesApi.ts";
import type { Shipment } from "../src/types.ts";

const wh = (over: Partial<Warehouse>): Warehouse =>
  ({
    id: "w1",
    code: "WH-DEMO-C01",
    name: "Acme 自用中转仓",
    forwarder: null,
    freeDays: 14,
    active: true,
    ...over,
  }) as Warehouse;

const ship = (over: Partial<Shipment>): Shipment =>
  ({ id: "x", pageId: "x", item: "Demo", status: "运输中", latest: "", trackingNo: "DEMO-1", eventAt: "", ...over }) as Shipment;

const fwd = (warehouse: string | null) => ({ forwarder: "other" as const, how: "manual" as const, warehouse, domesticTrackingNo: null, domesticCarrier: null });

describe("转运仓库包裹同步", () => {
  it("splits a warehouse's parcels into at-warehouse, on-the-way-in and already-left; delivered ones drop out", () => {
    const list = [wh({ id: "w1" }), wh({ id: "w2", code: "WH-DEMO-C02", name: "Demo 二号仓" })];
    const data: ForwardingData = {
      forwarders: [],
      packages: {
        p1: fwd("WH-DEMO-C01"),
        p2: fwd("WH-DEMO-C01"),
        p3: fwd("WH-DEMO-C01"),
        p4: fwd("WH-DEMO-C01"),
        p5: fwd("WH-DEMO-C02"),
      },
    };
    const shipments = [
      ship({ id: "1", serverPackageId: "p1", status: "待集运" }),
      ship({ id: "2", serverPackageId: "p2", packageStage: "pending_ship", status: "待发货" }),
      ship({ id: "3", serverPackageId: "p3", packageStage: "customs" }),
      ship({ id: "4", serverPackageId: "p4", packageStage: "delivered", status: "已签收" }),
      ship({ id: "5", serverPackageId: "p5", status: "待集运" }),
      ship({ id: "6", status: "待集运" }),
    ];
    const b = bucketsByWarehouse(shipments, data, list);
    const ids = (k: "inbound" | "awaiting" | "departed", w = "w1") => (b.get(w)?.[k] || []).map((p) => p.s.id);
    expect(ids("inbound")).toEqual(["1"]);
    expect(ids("awaiting")).toEqual(["2"]);
    expect(ids("departed")).toEqual(["3"]);
    expect(ids("inbound", "w2")).toEqual(["5"]);
    expect(bucketsByWarehouse(shipments, undefined, list).size).toBe(0);
  });

  it("adds CNY per order, once per order, and says how many orders had no amount", () => {
    const p = (id: string, orderId: string, cny: number | null) => ({ s: ship({ id, serverOrderId: orderId, amountCnyValue: cny }), stage: "at_warehouse" });
    expect(cnyTotal([p("a", "o1", 1210), p("b", "o1", 1210), p("c", "o2", 650.4)])).toEqual({ total: 1860.4, known: 2, count: 2 });
    expect(cnyTotal([p("a", "o1", 100), p("b", "o2", null)])).toEqual({ total: 100, known: 1, count: 2 });
    expect(cnyTotal([p("a", "o1", null)])).toBeNull();
    expect(cnyTotal([])).toBeNull();
    expect(cnyText(1860.4)).toBe("CNY 1,860");
  });

  it("counts free storage days by Beijing date, the same way the consolidation preview does", () => {
    const now = Date.parse("2026-12-17T02:20:00Z"); // 北京 12-17 10:20
    expect(freeDaysLeft(14, "2026-12-17T04:00:00+08:00", now)).toBe(14);
    expect(freeDaysLeft(14, "2026-12-14T00:00:00.000Z", now)).toBe(11);
    expect(freeDaysLeft(14, "2026-12-03T12:00:00+08:00", now)).toBe(0);
    expect(freeDaysLeft(14, "2026-11-30T12:00:00+08:00", now)).toBe(-3);
    expect(freeDaysLeft(14, null, now)).toBeNull();
    expect(freeDaysLeft(14, "不是日期", now)).toBeNull();
    expect(inboundDayLabel("2026-12-03T17:00:00.000Z", Date.parse("2026-12-14T00:00:00Z"))).toBe("12-04");
    expect(inboundDayLabel(null)).toBe("");
  });

  it("puts the mini progress on the right node", () => {
    expect(miniStepIndex("awaiting_inbound", false)).toBe(0);
    expect(miniStepIndex("awaiting_inbound", true)).toBe(1);
    expect(miniStepIndex("at_warehouse", true)).toBe(2);
    expect(miniStepIndex("intl_transit", true)).toBe(3);
    expect(miniStepIndex("domestic", true)).toBe(3);
  });

  it("writes short times", () => {
    expect(shortTime("2026-12-14", Date.parse("2026-12-15T00:00:00Z"))).toBe("12-14");
    expect(shortTime("2026-12-14T01:12:00Z", Date.parse("2026-12-15T00:00:00Z"))).toBe("12-14 09:12");
    expect(shortTime("2026-12-14T18:30:00Z", Date.parse("2026-12-15T00:00:00Z"))).toBe("12-15 02:30");
    expect(shortTime("")).toBe("");
    expect(shortTime("tomorrow")).toBe("tomorrow");
  });
});
