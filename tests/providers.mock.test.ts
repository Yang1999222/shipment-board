import { describe, expect, it } from "vitest";
import { mockProvider } from "../scripts/providers/mock.mjs";

describe("mock logistics provider", () => {
  it("returns simulated timeline for a normal tracking number", async () => {
    const result = await mockProvider.query("SF0200919006933", "顺丰");
    expect(result.ok).toBe(true);
    expect(result.provider).toBe("mock");
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.message).toMatch(/模拟/);
  });

  it("surfaces a clear failure without inventing lost package", async () => {
    const result = await mockProvider.query("FAIL1234567890");
    expect(result.ok).toBe(false);
    expect(result.events).toEqual([]);
    expect(result.message).toMatch(/失败/);
  });
});
