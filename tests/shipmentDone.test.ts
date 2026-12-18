import { describe, expect, it } from "vitest";
import { isShipmentDone } from "../src/lib/shipmentDone.ts";
import { STALE_WATCH_MS, withStaleWatch } from "../src/lib/staleWatch.ts";
import { buildTrackWatchReport } from "../src/lib/trackWatchBoard.ts";
import type { Shipment } from "../src/types.ts";

/** One package of a two-package order: the order is 部分签收 (active). */
function partialOrderPackage(stage: string, eventAt: string): Shipment {
  return {
    id: `p-${stage}`,
    pageId: `server-o1-p-${stage}`,
    notionUrl: "",
    name: "PS5 硬盘",
    item: "PS5 硬盘",
    platform: "楽天市場",
    orderId: "PERF-1",
    carrier: "DHL",
    trackingNo: `TRK-${stage}`,
    status: "部分签收",
    tone: "warning",
    filterTag: "active",
    pct: 70,
    latest: "",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    eventAt,
    source: "server",
    serverOrderId: "o1",
    serverPackageId: `p-${stage}`,
    packageStage: stage,
  } as Shipment;
}

describe("isShipmentDone", () => {
  it("uses the order status when it is final", () => {
    expect(isShipmentDone({ filterTag: "done", status: "已签收" })).toBe(true);
    expect(isShipmentDone({ filterTag: "active", status: "已取消" })).toBe(true);
    expect(isShipmentDone({ filterTag: "active", status: "运输中" })).toBe(false);
  });

  it("treats a delivered or cancelled package in a 部分签收 order as done", () => {
    expect(isShipmentDone({ filterTag: "active", status: "部分签收", packageStage: "delivered" })).toBe(true);
    expect(isShipmentDone({ filterTag: "active", status: "部分签收", packageStage: "cancelled" })).toBe(true);
    expect(isShipmentDone({ filterTag: "active", status: "部分签收", packageStage: "in_transit" })).toBe(false);
  });
});

describe("delivered package of a 部分签收 order", () => {
  const now = Date.parse("2026-12-05T12:00:00.000Z");
  const old = new Date(now - STALE_WATCH_MS - 86_400_000).toISOString();
  const delivered = partialOrderPackage("delivered", old);
  const moving = partialOrderPackage("in_transit", old);

  it("is not flagged 久未更新; its in-transit sibling still is", () => {
    const [a, b] = withStaleWatch([delivered, moving], now);
    expect(a).toBe(delivered);
    expect(b?.filterTag).toBe("watch");
  });

  it("is not counted on the 物流动态检测 board", () => {
    const report = buildTrackWatchReport([delivered, moving], now);
    expect(report.items.map((i) => i.trackingNo)).toEqual(["TRK-in_transit"]);
    expect(report.items).toHaveLength(1);
  });
});
