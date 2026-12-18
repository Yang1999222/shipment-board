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
            },
          ],
        },
      ],
    });
    expect(next.steps[0]?.title).toMatch(/delivered/i);
    expect(next.latest).toMatch(/delivered/i);
  });
});
