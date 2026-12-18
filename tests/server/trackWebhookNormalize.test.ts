import { describe, expect, it } from "vitest";
import {
  extractWebhookToken,
  normalizeTrackWebhookBody,
} from "../../server/services/trackWebhookNormalize.ts";

describe("normalizeTrackWebhookBody", () => {
  it("maps generic trackingNo payloads", () => {
    const rows = normalizeTrackWebhookBody({
      trackingNo: "SF123",
      carrier: "SF",
      status: "in_transit",
      events: [
        { time: "2026-12-02T10:00:00Z", description: "Departed", location: "HK" },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe("generic");
    expect(rows[0]!.trackingNo).toBe("SF123");
    expect(rows[0]!.events[0]!.description).toBe("Departed");
  });

  it("maps Ship24 trackings[] payloads", () => {
    const rows = normalizeTrackWebhookBody({
      trackings: [
        {
          tracker: {
            trackerId: "tid-1",
            trackingNumber: "9400115901047177598206",
          },
          shipment: { statusMilestone: "delivered" },
          events: [
            {
              status: "Delivered to the addressee",
              occurrenceDatetime: "2025-03-04T17:12:57",
              location: "SAN RAFAEL, CA 94901",
              courierCode: "us-post",
            },
          ],
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe("ship24");
    expect(rows[0]!.trackingNo).toBe("9400115901047177598206");
    expect(rows[0]!.status).toBe("delivered");
    expect(rows[0]!.carrier).toBe("us-post");
    expect(rows[0]!.events[0]!.description).toMatch(/Delivered/);
  });
});

describe("extractWebhookToken", () => {
  it("reads custom header or Bearer", () => {
    expect(
      extractWebhookToken({ "x-track-webhook-token": "abc" }),
    ).toBe("abc");
    expect(
      extractWebhookToken({ authorization: "Bearer ship24-secret" }),
    ).toBe("ship24-secret");
  });
});
