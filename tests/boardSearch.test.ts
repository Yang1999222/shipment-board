import { describe, expect, it } from "vitest";
import {
  filterShipmentsByQuery,
  shipmentMatchesQuery,
} from "../src/lib/boardSearch.ts";
import type { Shipment } from "../src/types.ts";

function sample(partial: Partial<Shipment> & Pick<Shipment, "id" | "name">): Shipment {
  return {
    pageId: partial.id,
    notionUrl: "",
    item: partial.name,
    platform: "Amazon.co.jp",
    orderId: "250-1111111-2222222",
    carrier: "ECMS",
    trackingNo: "ESECMJ1090001001",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 55,
    latest: "在途",
    eventAt: "",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

describe("boardSearch", () => {
  const rows = [
    sample({ id: "a", name: "ELECOM 鼠标", trackingNo: "ESECMJ1" }),
    sample({
      id: "b",
      name: "Fitness Tracker",
      platform: "Amazon.com",
      orderId: "112-9001002-2002002",
      trackingNo: "1Z999",
    }),
  ];

  it("matches platform / tracking / order no / amount", () => {
    expect(shipmentMatchesQuery(rows[0]!, "esecmj")).toBe(true);
    expect(shipmentMatchesQuery(rows[1]!, "amazon.com")).toBe(true);
    expect(shipmentMatchesQuery(rows[1]!, "112-900")).toBe(true);
    expect(
      shipmentMatchesQuery(
        sample({ id: "c", name: "Whoop", amount: "$219.99" }),
        "219.99",
      ),
    ).toBe(true);
    expect(shipmentMatchesQuery(rows[0]!, "不存在")).toBe(false);
  });

  it("filters list and treats empty query as all", () => {
    expect(filterShipmentsByQuery(rows, "").length).toBe(2);
    expect(filterShipmentsByQuery(rows, "鼠标").map((s) => s.id)).toEqual([
      "a",
    ]);
  });
});
