import { describe, expect, it } from "vitest";
import { selectPackagesForFinalDelivery } from "../../src/domain/consolidation.ts";

describe("T09 selectPackagesForFinalDelivery", () => {
  it("omits inbound when outbound exists and weights outbound slots", () => {
    const pkgs = [
      { id: "in-a" },
      { id: "in-b" },
      { id: "out-1" },
      { id: "plain" },
    ];
    const edges = [
      { consolidationId: "c1", packageId: "in-a", role: "inbound" },
      { consolidationId: "c1", packageId: "in-b", role: "inbound" },
      { consolidationId: "c1", packageId: "out-1", role: "outbound" },
    ];
    const got = selectPackagesForFinalDelivery(pkgs, edges);
    expect(got.map((p) => p.id)).toEqual(["out-1", "plain"]);
    expect(got.find((p) => p.id === "out-1")?.fulfillmentSlots).toBe(2);
    expect(got.find((p) => p.id === "plain")?.fulfillmentSlots).toBe(1);
  });

  it("keeps inbound when consolidation has no outbound yet", () => {
    const pkgs = [{ id: "in-a" }, { id: "in-b" }];
    const edges = [
      { consolidationId: "c1", packageId: "in-a", role: "inbound" },
      { consolidationId: "c1", packageId: "in-b", role: "inbound" },
    ];
    const got = selectPackagesForFinalDelivery(pkgs, edges);
    expect(got.map((p) => p.id)).toEqual(["in-a", "in-b"]);
    expect(got.every((p) => p.fulfillmentSlots === 1)).toBe(true);
  });

  it("拆箱: omits parent and weights each outbound as 1", () => {
    const pkgs = [{ id: "parent" }, { id: "out-a" }, { id: "out-b" }];
    const edges = [
      { consolidationId: "s1", packageId: "parent", role: "inbound" },
      { consolidationId: "s1", packageId: "out-a", role: "outbound" },
      { consolidationId: "s1", packageId: "out-b", role: "outbound" },
    ];
    const got = selectPackagesForFinalDelivery(pkgs, edges);
    expect(got.map((p) => p.id).sort()).toEqual(["out-a", "out-b"]);
    expect(got.every((p) => p.fulfillmentSlots === 1)).toBe(true);
  });
});
