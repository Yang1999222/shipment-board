import { describe, expect, it } from "vitest";
import {
  groupShipmentsByHomeColumn,
  homeColumnForShipment,
  isStaleShipment,
  sortHomeColumn,
  trackingTail,
} from "../src/lib/homePipeline.ts";
import { STALE_WATCH_MS } from "../src/lib/staleWatch.ts";
import type { Shipment } from "../src/types.ts";

function row(partial: Partial<Shipment> & Pick<Shipment, "id">): Shipment {
  return {
    pageId: partial.pageId || partial.id,
    notionUrl: "",
    name: partial.name || partial.id,
    item: partial.item || partial.id,
    platform: "Amazon",
    orderId: "",
    carrier: "ECMS",
    trackingNo: "DEMO-INT-6083",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 55,
    latest: "在途",
    eventAt: new Date().toISOString(),
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

describe("homePipeline", () => {
  it("maps stages and customs/domestic heuristics", () => {
    expect(
      homeColumnForShipment(
        row({ id: "1", packageStage: "pending_ship", status: "待发货", latest: "" }),
      ),
    ).toBe("awaiting_inbound");
    expect(
      homeColumnForShipment(row({ id: "2", packageStage: "at_warehouse", status: "待集运" })),
    ).toBe("at_warehouse");
    expect(
      homeColumnForShipment(
        row({ id: "3", packageStage: "in_transit", latest: "进口清关处理中", status: "运输中" }),
      ),
    ).toBe("customs");
    expect(
      homeColumnForShipment(
        row({
          id: "3b",
          packageStage: "customs",
          status: "待发货",
          latest: "进口清关处理中",
        }),
      ),
    ).toBe("customs");
    expect(
      homeColumnForShipment(
        row({ id: "4", packageStage: "in_transit", latest: "宁波鄞州营业点派送中" }),
      ),
    ).toBe("domestic");
    expect(homeColumnForShipment(row({ id: "5", filterTag: "done", status: "已签收" }))).toBe(
      null,
    );
  });

  it("groups into five columns and detects stale", () => {
    const now = Date.parse("2026-12-08T00:00:00.000Z");
    const old = new Date(now - STALE_WATCH_MS - 3600_000).toISOString();
    const groups = groupShipmentsByHomeColumn([
      row({ id: "a", packageStage: "pending_ship", status: "待发货" }),
      row({
        id: "b",
        packageStage: "in_transit",
        latest: "进口清关处理中",
        eventAt: old,
      }),
    ]);
    expect(groups.awaiting_inbound).toHaveLength(1);
    expect(groups.customs).toHaveLength(1);
    expect(isStaleShipment(groups.customs[0]!, now)).toBe(true);
  });

  it("tails tracking numbers", () => {
    expect(trackingTail("DEMO-INT-6083")).toBe("6083");
    expect(trackingTail("")).toBe("—");
  });
});

describe("sortHomeColumn (每列先显示的卡片)", () => {
  it("puts stalled packages first, then the newest event", () => {
    const now = Date.parse("2026-12-09T00:00:00Z");
    const hours = (h: number) => new Date(now - h * 3600_000).toISOString();
    const list = [
      row({ id: "new", packageStage: "in_transit", trackingNo: "1234567890", eventAt: hours(1) }),
      row({ id: "stale", packageStage: "in_transit", trackingNo: "1234567891", eventAt: hours(24 * 10) }),
      row({ id: "mid", packageStage: "in_transit", trackingNo: "1234567892", eventAt: hours(5) }),
      row({ id: "none", packageStage: "in_transit", trackingNo: "", eventAt: "" }),
    ];
    expect(sortHomeColumn(list, now).map((s) => s.id)).toEqual(["stale", "new", "mid", "none"]);
  });
});
