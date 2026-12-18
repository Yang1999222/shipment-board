import { describe, expect, it } from "vitest";
import { confirmedInputToApiBody } from "../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";

describe("confirmedInputToApiBody", () => {
  it("maps paste confirm fields to create-order body", () => {
    const body = confirmedInputToApiBody({
      itemNote: "Whoop 表带",
      platform: "Amazon.co.jp",
      orderNo: "503-TEST-1",
      trackingNo: "JD014TEST",
      carrier: "DHL",
      status: "运输中",
      amount: "12800",
      currency: "JPY",
    });
    expect(body.platform).toBe("Amazon.co.jp");
    expect(body.orderNo).toBe("503-TEST-1");
    expect(body.package).toEqual({
      carrier: "DHL",
      trackingNo: "JD014TEST",
      stage: "in_transit",
    });
    expect(body.items?.[0]?.name).toBe("Whoop 表带");
  });

  it("defaults platform when empty", () => {
    const body = confirmedInputToApiBody({ itemNote: "仅备注" });
    expect(body.platform).toBe("本地录入");
    expect(body.package).toBeUndefined();
  });
});

describe("apiOrderToShipments", () => {
  it("expands one package per board card", () => {
    const cards = apiOrderToShipments({
      id: "ord-1",
      platform: "Amazon.co.jp",
      accountKey: null,
      orderNo: "503-1",
      mergeKey: "Amazon.co.jp｜503-1",
      orderedAt: null,
      currency: "JPY",
      amount: "100",
      status: "运输中",
      latestSummary: null,
      expectedDeliveryDate: null,
      notes: "前端对接冒烟",
      createdAt: "2026-11-24T15:00:00.000Z",
      updatedAt: "2026-11-24T15:00:00.000Z",
      packages: [
        {
          id: "pkg-1",
          carrier: "DHL",
          trackingNo: "JD014",
          stage: "in_transit",
          latestSummary: null,
          expectedDeliveryDate: null,
        },
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.source).toBe("server");
    expect(cards[0]!.trackingNo).toBe("JD014");
    expect(cards[0]!.serverOrderId).toBe("ord-1");
    expect(cards[0]!.orderId).toBe("503-1");
    expect(cards[0]!.filterTag).toBe("active");
    expect(cards[0]!.name).toBe("前端对接冒烟");
    expect(cards[0]!.amount).toBe("¥100");
  });

  it("keeps full product name on item and raw notes (no title sanitizer)", () => {
    const longName =
      "Acme.Net AX3000 (Travel AX) Pocket-Sized Travel Wi-Fi 6 Router 2.5G Ports Secure OpenVPN WireGuard";
    const cards = apiOrderToShipments({
      id: "ord-full-name",
      platform: "Amazon.co.jp",
      accountKey: null,
      orderNo: "250-FULL-1",
      mergeKey: "Amazon.co.jp｜250-FULL-1",
      orderedAt: null,
      currency: "JPY",
      amount: "12980",
      status: "运输中",
      latestSummary: null,
      expectedDeliveryDate: null,
      notes: `${longName}｜Amazon.co.jp｜250-FULL-1`,
      createdAt: "2026-12-04T03:00:00.000Z",
      updatedAt: "2026-12-04T03:00:00.000Z",
      items: [{ id: "it-1", name: longName, quantity: 1 }],
      packages: [
        {
          id: "pkg-full",
          carrier: "Yamato",
          trackingNo: "FULLTRACK1",
          stage: "in_transit",
          latestSummary: null,
          expectedDeliveryDate: null,
        },
      ],
    });
    expect(cards[0]!.orderId).toBe("250-FULL-1");
    expect(cards[0]!.item).toBe(longName);
    expect(cards[0]!.note).toContain(longName);
    expect(cards[0]!.name.endsWith("…")).toBe(true);
  });

  it("prefers coverage-gated order status over delivered package card", () => {
    const cards = apiOrderToShipments({
      id: "ord-cov",
      platform: "Amazon.co.jp",
      accountKey: null,
      orderNo: "503-cov",
      mergeKey: "Amazon.co.jp｜503-cov",
      orderedAt: null,
      currency: "JPY",
      amount: null,
      status: "部分签收",
      latestSummary: null,
      expectedDeliveryDate: null,
      notes: null,
      createdAt: "2026-12-02T12:00:00.000Z",
      updatedAt: "2026-12-02T12:00:00.000Z",
      items: [
        { id: "i1", name: "A", quantity: 1 },
        { id: "i2", name: "B", quantity: 1 },
      ],
      packages: [
        {
          id: "pkg-cov",
          carrier: "DHL",
          trackingNo: "COV1",
          stage: "delivered",
          latestSummary: "Delivered",
          expectedDeliveryDate: null,
        },
      ],
    });
    expect(cards[0]!.status).toBe("部分签收");
    expect(cards[0]!.orderStatus).toBe("部分签收");
    expect(cards[0]!.expectedItemUnits).toBe(2);
    expect(cards[0]!.filterTag).toBe("active");
  });

  it("uses package lastEventAt for board eventAt, not order.updatedAt", () => {
    const cards = apiOrderToShipments({
      id: "ord-clock",
      platform: "Amazon.co.jp",
      accountKey: null,
      orderNo: "503-clock",
      mergeKey: "Amazon.co.jp｜503-clock",
      orderedAt: null,
      currency: "JPY",
      amount: null,
      status: "运输中",
      latestSummary: "订单写时钟",
      expectedDeliveryDate: null,
      notes: null,
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T20:00:00.000Z",
      packages: [
        {
          id: "pkg-clock",
          carrier: "DHL",
          trackingNo: "CLK1",
          stage: "in_transit",
          latestSummary: "途中",
          expectedDeliveryDate: null,
          lastEventAt: "2026-11-20T08:00:00.000Z",
        },
      ],
    });
    expect(cards[0]!.eventAt).toBe("2026-11-20T08:00:00.000Z");
  });

  it("uses product from notes when items are empty", () => {
    const cards = apiOrderToShipments({
      id: "ord-2",
      platform: "Amazon.com",
      accountKey: null,
      orderNo: "112-9",
      mergeKey: "Amazon.com｜112-9",
      orderedAt: null,
      currency: "USD",
      amount: "59.99",
      status: "运输中",
      latestSummary: null,
      expectedDeliveryDate: null,
      notes: "Fitness Trackers｜Amazon.com｜112-9",
      createdAt: "2026-11-24T15:00:00.000Z",
      updatedAt: "2026-11-24T15:00:00.000Z",
      items: [],
      packages: [
        {
          id: "pkg-2",
          carrier: "USPS",
          trackingNo: "9400",
          stage: "in_transit",
          latestSummary: null,
          expectedDeliveryDate: null,
        },
      ],
    });
    expect(cards[0]!.name).toBe("Fitness Trackers");
    expect(cards[0]!.item).toBe("Fitness Trackers");
    expect(cards[0]!.amount).toBe("$59.99");
  });
});
