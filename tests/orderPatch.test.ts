import { describe, expect, it } from "vitest";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { mergeOrders, orderIdsForPackage, toListOrder } from "../src/lib/orderPatch.ts";
import { apiOrderToShipmentsCached } from "../src/lib/serverOrders.ts";
import { withStaleWatch } from "../src/lib/staleWatch.ts";

function order(id: string, pkgIds: string[] = [], extra: Partial<ApiOrder> = {}): ApiOrder {
  return {
    id,
    platform: "Mercari",
    accountKey: null,
    orderNo: id,
    mergeKey: null,
    orderedAt: null,
    currency: "JPY",
    amount: "1000",
    status: "运输中",
    latestSummary: null,
    expectedDeliveryDate: null,
    notes: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    items: [{ id: `${id}-i`, name: "保温杯", quantity: 1 }],
    packages: pkgIds.map((p) => ({ id: p, stage: "in_transit", trackingNo: `T-${p}` }) as never),
    ...extra,
  };
}

describe("mergeOrders", () => {
  const a = order("a", ["p1"]);
  const b = order("b", ["p2", "shared"]);
  const c = order("c", ["shared"]);
  const list = [a, b, c];

  it("replaces in place, keeps other objects identical", () => {
    const b2 = order("b", ["p2", "shared"], { status: "已签收" });
    const next = mergeOrders(list, [{ id: "b", order: b2 }]);
    expect(next.map((o) => o.id)).toEqual(["a", "b", "c"]);
    expect(next[0]).toBe(a);
    expect(next[1]).toBe(b2);
    expect(next[2]).toBe(c);
  });

  it("drops deleted orders and puts new ones first", () => {
    const d = order("d");
    const next = mergeOrders(list, [
      { id: "a", order: null },
      { id: "d", order: d },
    ]);
    expect(next.map((o) => o.id)).toEqual(["d", "b", "c"]);
  });

  it("returns the same array when there is nothing to merge", () => {
    expect(mergeOrders(list, [])).toBe(list);
  });

  it("finds every order holding a package", () => {
    expect(orderIdsForPackage(list, "shared")).toEqual(["b", "c"]);
    expect(orderIdsForPackage(list, "nope")).toEqual([]);
  });

  it("toListOrder strips detail-only fields", () => {
    const listOrder = toListOrder({ ...a, timeline: [], packageEvents: [] });
    expect("timeline" in listOrder).toBe(false);
    expect("packageEvents" in listOrder).toBe(false);
    expect(listOrder.id).toBe("a");
  });
});

describe("view-model caches keep unchanged rows identical", () => {
  it("apiOrderToShipmentsCached returns the same rows for the same order", () => {
    const o = order("x", ["px"]);
    expect(apiOrderToShipmentsCached(o)).toBe(apiOrderToShipmentsCached(o));
    expect(apiOrderToShipmentsCached({ ...o })).not.toBe(apiOrderToShipmentsCached(o));
  });

  it("withStaleWatch reuses the decorated row while the day count is the same", () => {
    const rows = apiOrderToShipmentsCached(order("y", ["py"]));
    const quiet = rows.map((r) => ({ ...r, eventAt: "2026-10-01T00:00:00.000Z" }));
    const now = Date.parse("2026-12-05T00:00:00.000Z");
    const first = withStaleWatch(quiet, now);
    expect(first[0]!.filterTag).toBe("watch");
    expect(withStaleWatch(quiet, now + 60_000)[0]).toBe(first[0]);
    const nextDay = withStaleWatch(quiet, now + 86_400_000)[0]!;
    expect(nextDay).not.toBe(first[0]);
    expect(nextDay.latest).toMatch(/未更新/);
  });
});
