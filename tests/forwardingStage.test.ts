/** v2.9.0 我的转运：阶段筛选和「没认出 = 其他」。 */
import { describe, expect, it } from "vitest";
import { forwardingFor, matchesStage, stageOf, type ForwardingData } from "../src/lib/forwardingApi.ts";
import type { Shipment } from "../src/types.ts";

const ship = (over: Partial<Shipment>): Shipment =>
  ({ id: "x", pageId: "x", item: "Demo", status: "运输中", latest: "", trackingNo: "DEMO-1", eventAt: "", ...over }) as Shipment;

describe("我的转运 · 阶段", () => {
  it("uses the home board columns; done parcels are 已签收 unless cancelled", () => {
    expect(stageOf(ship({ packageStage: "customs" }))).toBe("customs");
    expect(stageOf(ship({ status: "待集运" }))).toBe("at_warehouse");
    expect(stageOf(ship({ status: "已签收", filterTag: "done", packageStage: "delivered" }))).toBe("delivered");
    expect(stageOf(ship({ status: "已取消", filterTag: "done", packageStage: "cancelled" }))).toBe("cancelled");
  });

  it("全部在途 leaves out delivered and cancelled", () => {
    expect(matchesStage(ship({ packageStage: "in_transit" }), "active")).toBe(true);
    expect(matchesStage(ship({ status: "已签收", filterTag: "done", packageStage: "delivered" }), "active")).toBe(false);
    expect(matchesStage(ship({ status: "已签收", filterTag: "done", packageStage: "delivered" }), "delivered")).toBe(true);
    expect(matchesStage(ship({ status: "已取消", filterTag: "done", packageStage: "cancelled" }), "delivered")).toBe(false);
  });

  it("a parcel the server did not recognise counts as 其他", () => {
    const data: ForwardingData = {
      forwarders: [],
      packages: { p1: { forwarder: "myus", how: "text", warehouse: null, domesticTrackingNo: null, domesticCarrier: null } },
    };
    expect(forwardingFor(ship({ serverPackageId: "p1" }), data).forwarder).toBe("myus");
    expect(forwardingFor(ship({ serverPackageId: "p2" }), data).forwarder).toBe("other");
    expect(forwardingFor(ship({}), undefined).forwarder).toBe("other");
  });
});
