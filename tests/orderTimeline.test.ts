import { describe, expect, it } from "vitest";
import {
  enrichShipmentWithOrderDetail,
  eventsToSteps,
} from "../src/lib/orderTimeline.ts";
import type { Shipment } from "../src/types.ts";

function base(): Shipment {
  return {
    id: "o:p",
    pageId: "server-o-p",
    notionUrl: "",
    name: "测试",
    item: "测试",
    platform: "Amazon.co.jp",
    orderId: "250-1",
    carrier: "ECMS",
    trackingNo: "ESECMJ1",
    status: "已签收",
    tone: "success",
    filterTag: "done",
    pct: 100,
    latest: "旧摘要",
    eventAt: "",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [{ title: "旧摘要", state: "done" }],
    source: "server",
    serverOrderId: "o1",
    serverPackageId: "p1",
  };
}

describe("orderTimeline", () => {
  it("maps newest-first events to steps", () => {
    const steps = eventsToSteps(
      [
        {
          occurredAt: "2026-11-04T08:05:18.000Z",
          summary: "已签收",
        },
        {
          occurredAt: "2026-11-02T10:35:12.000Z",
          summary: "清关放行",
        },
      ],
      true,
    );
    expect(steps).toHaveLength(2);
    expect(steps[0]?.title).toBe("已签收");
    expect(steps[0]?.state).toBe("done");
    expect(steps[1]?.title).toBe("清关放行");
  });

  it("enriches shipment from matching packageEvents", () => {
    const next = enrichShipmentWithOrderDetail(base(), {
      id: "o1",
      packageEvents: [
        {
          packageId: "p1",
          events: [
            {
              occurredAt: "2026-11-04T08:05:18.000Z",
              summary: "Shipment delivered",
              latest: true,
            },
          ],
        },
      ],
    });
    expect(next.steps[0]?.title).toMatch(/delivered/i);
    expect(next.latest).toMatch(/delivered/i);
    expect(next.eventAt).toBe("2026-11-04T08:05:18.000Z");
  });

  it("时间和最新动态照服务端标的那条，不照排在最上面的", () => {
    const events = [
      { occurredAt: "2026-11-04T08:00:00.000Z", summary: "上一个单号：派送中" },
      { occurredAt: "2026-11-03T08:00:00.000Z", summary: "新单号：已揽收", latest: true },
    ];
    const next = enrichShipmentWithOrderDetail(base(), { id: "o1", packageEvents: [{ packageId: "p1", events }] });
    expect([next.eventAt, next.latest]).toEqual(["2026-11-03T08:00:00.000Z", "新单号：已揽收"]);
    // 一条都没标（只剩删掉的单号的、只有将来的预告）：照清单的
    const none = enrichShipmentWithOrderDetail(base(), { id: "o1", packageEvents: [{ packageId: "p1", events: events.slice(0, 1) }] });
    expect([none.eventAt, none.latest]).toEqual(["", "旧摘要"]);
  });
});
