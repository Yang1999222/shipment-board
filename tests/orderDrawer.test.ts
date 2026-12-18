/** v2.11.0 清单 · 订单详情抽屉：商品在哪个运单、金额、日期。 */
import { describe, expect, it } from "vitest";
import { itemParcels, money, orderDay } from "../src/lib/orderDrawer.ts";

const items = [
  { id: "i1", name: "Fitbit 手环", quantity: 1, unitPrice: "12" },
  { id: "i2", name: "手环替换表带", quantity: 2, unitPrice: "3" },
  { id: "i3", name: "取消的一行", quantity: 1, cancelled: true },
];

describe("itemParcels", () => {
  it("one parcel and no allocations: every live line is in it", () => {
    const m = itemParcels(items, [{ id: "p1", trackingNo: "DEMO-INT-6083" }], []);
    expect(m.get("i1")).toEqual([{ packageId: "p1", trackingNo: "DEMO-INT-6083", quantity: 1 }]);
    expect(m.get("i2")?.[0]?.quantity).toBe(2);
    expect(m.has("i3")).toBe(false);
  });

  it("uses allocations when there are several parcels; unknown parcels are skipped", () => {
    const pk = [
      { id: "p1", trackingNo: "DEMO-INT-6083" },
      { id: "p2", trackingNo: "DEMO-INT-6084" },
    ];
    const m = itemParcels(items, pk, [
      { orderItemId: "i2", packageId: "p1", quantity: 1 },
      { orderItemId: "i2", packageId: "p2", quantity: 1 },
      { orderItemId: "i1", packageId: "gone", quantity: 1 },
    ]);
    expect(m.get("i2")?.map((x) => x.trackingNo)).toEqual(["DEMO-INT-6083", "DEMO-INT-6084"]);
    expect(m.has("i1")).toBe(false);
    // several parcels, nothing allocated: unknown
    expect(itemParcels(items, pk, []).size).toBe(0);
  });
});

describe("money / orderDay", () => {
  it("formats amounts and Shanghai days", () => {
    expect(money("18", "usd")).toBe("USD 18.00");
    expect(money("12.5", null)).toBe("12.50");
    expect(money("11000.0000", "JPY")).toBe("JPY 11,000");
    expect(money("1234.5", "usd")).toBe("USD 1,234.50");
    expect(money(null, "USD")).toBe("");
    expect(money("x", "USD")).toBe("");
    expect(orderDay("2026-11-27T17:00:00Z")).toBe("2026-11-28");
    expect(orderDay(null)).toBe("");
    expect(orderDay("bad")).toBe("");
  });
});
