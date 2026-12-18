import { describe, expect, it } from "vitest";
import {
  assessFulfillmentCoverage,
  recomputeOrderStatus,
} from "../../src/domain/status.ts";

describe("allocation-based fulfillment coverage", () => {
  it("uses allocated quantities instead of package count", () => {
    const pkgs = [
      { id: "p1", stage: "delivered" as const },
      { id: "p2", stage: "in_transit" as const },
    ];
    const cov = assessFulfillmentCoverage(pkgs, {
      items: [{ quantity: 2 }, { quantity: 0, cancelled: true }],
      allocations: [
        { packageId: "p1", quantity: 2, delivered: true },
      ],
    });
    expect(cov.packageSlots).toBe(2);
    expect(cov.deliveredSlots).toBe(2);
    expect(cov.canCloseAsDelivered).toBe(true);
    expect(
      recomputeOrderStatus(pkgs, {
        items: [{ quantity: 2 }],
        allocations: [{ packageId: "p1", quantity: 2, delivered: true }],
      }),
    ).toBe("已签收");
  });
});
