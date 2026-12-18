import { describe, expect, it } from "vitest";
import {
  normalizeReviewProposed,
  reviewProposedHasTracking,
} from "../src/lib/reviewProposed.ts";

describe("normalizeReviewProposed", () => {
  it("maps Notion flat fields", () => {
    const n = normalizeReviewProposed({
      source: "notion_import",
      flat: {
        购物平台: "Buy&Ship",
        运单号: "TBA123456789",
        商品名称: "仓内件",
        备注: "可集运",
      },
    });
    expect(n.platform).toBe("Buy&Ship");
    expect(n.trackingNo).toBe("TBA123456789");
    expect(n.package?.trackingNo).toBe("TBA123456789");
    expect(n.package?.carrier).toBe("Buy&Ship");
    expect(n.items?.[0]?.name).toBe("仓内件");
    expect(
      reviewProposedHasTracking({
        flat: { 运单号: "TBA123456789" },
      }),
    ).toBe(true);
    expect(reviewProposedHasTracking({ platform: "Buy&Ship" })).toBe(false);
  });

  it("keeps mail package shape", () => {
    const n = normalizeReviewProposed({
      platform: "Buy&Ship",
      package: { trackingNo: "1Z999AA10123456784", carrier: "UPS" },
      notes: "货件到达",
    });
    expect(n.platform).toBe("Buy&Ship");
    expect(n.trackingNo).toBe("1Z999AA10123456784");
    expect(n.carrier).toBe("UPS");
  });
});
