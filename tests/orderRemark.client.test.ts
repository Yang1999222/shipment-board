import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { confirmedInputToApiBody, setServerOrderRemark } from "../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";
import { filterShipmentsByQuery } from "../src/lib/boardSearch.ts";

function order(extra: Partial<ApiOrder> = {}): ApiOrder {
  return {
    id: "o-remark",
    platform: "本地录入",
    accountKey: null,
    orderNo: null,
    mergeKey: null,
    orderedAt: null,
    currency: null,
    amount: null,
    status: "运输中",
    latestSummary: null,
    expectedDeliveryDate: null,
    notes: "Whoop 表带",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    items: [{ id: "i1", name: "Whoop 表带", quantity: 1 }],
    packages: [{ id: "p1", stage: "in_transit", trackingNo: "SF1" } as never],
    ...extra,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("备注 on the client", () => {
  it("manual add sends the remark separately from the item name", () => {
    const body = confirmedInputToApiBody({ itemNote: "Whoop 表带", remark: "  送朋友  " });
    expect(body.notes).toBe("Whoop 表带");
    expect(body.remark).toBe("送朋友");
    expect(confirmedInputToApiBody({ itemNote: "x", remark: "  " }).remark).toBeUndefined();
  });

  it("rows carry the remark and search finds it", () => {
    const rows = apiOrderToShipments(order({ remark: "生日礼物" }));
    expect(rows[0]!.remark).toBe("生日礼物");
    expect(filterShipmentsByQuery(rows, "生日")).toHaveLength(1);
    expect(apiOrderToShipments(order({ remark: null }))[0]!.remark).toBe("");
  });

  it("setServerOrderRemark posts JSON and reports server errors", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, remark: "转 DHL" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(setServerOrderRemark("o 1", "转 DHL")).resolves.toEqual({ ok: true, remark: "转 DHL" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/orders/o%201/remark");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ remark: "转 DHL" });

    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ ok: false, message: "订单不存在" }), { status: 404 }),
    );
    await expect(setServerOrderRemark("x", "y")).resolves.toEqual({ ok: false, message: "订单不存在" });
  });
});
