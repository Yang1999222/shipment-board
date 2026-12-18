import { describe, expect, it } from "vitest";
import { buildOrderPickIndex, orderTitle, searchOrderPick, trimAmount } from "../src/lib/orderPick.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";

function order(id: string, over: Partial<ApiOrder> = {}): ApiOrder {
  return {
    id,
    platform: "Acme Shop",
    accountKey: null,
    orderNo: `ACME-${id}`,
    mergeKey: null,
    orderedAt: "2026-11-01T00:00:00.000Z",
    currency: "USD",
    amount: "18.0000",
    status: "运输中",
    latestSummary: null,
    expectedDeliveryDate: null,
    notes: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    items: [{ id: `i-${id}`, name: `Acme 耳机 ${id}`, quantity: 1 }],
    packages: [{ id: `p-${id}`, carrier: "UPS", trackingNo: "1Z999AA10123456784", stage: "in_transit", latestSummary: null, expectedDeliveryDate: null }],
    ...over,
  };
}

describe("order pick", () => {
  it("lists only convertible foreign-currency orders, newest first", () => {
    const idx = buildOrderPickIndex([
      order("a", { orderedAt: "2026-10-01T00:00:00Z" }),
      order("b", { orderedAt: "2026-12-01T00:00:00Z", currency: "jpy", amount: "1500.0000" }),
      order("cny", { currency: "CNY" }),
      order("none", { amount: null }),
      order("bad", { currency: "" }),
      order("cancel", { status: "已取消" }),
    ]);
    expect(idx.map((e) => e.order.id)).toEqual(["b", "a"]);
    expect(idx[0]!.currency).toBe("JPY");
  });

  it("matches every word in any field, case-insensitive, up to the limit", () => {
    const idx = buildOrderPickIndex(Array.from({ length: 30 }, (_, i) => order(String(i))));
    expect(searchOrderPick(idx, "", 5)).toHaveLength(5);
    expect(searchOrderPick(idx, "acme-12").map((e) => e.order.id)).toEqual(["12"]);
    expect(searchOrderPick(idx, "耳机 acme-12").map((e) => e.order.id)).toEqual(["12"]);
    expect(searchOrderPick(idx, "456784 usd", 3)).toHaveLength(3);
    expect(searchOrderPick(idx, "nothing-like-this")).toEqual([]);
  });

  it("trims server amounts and picks a title", () => {
    expect(trimAmount("18.0000")).toBe("18");
    expect(trimAmount("1299.5000")).toBe("1299.5");
    expect(trimAmount(null)).toBe("");
    expect(orderTitle(order("x", { items: [] , notes: "Acme 备注；第二行" }))).toBe("Acme 备注");
    expect(orderTitle(order("y", { items: [], notes: null }))).toBe("ACME-y");
  });
});
