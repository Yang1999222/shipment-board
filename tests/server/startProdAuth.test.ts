import { describe, expect, it } from "vitest";
import { accessWarnings } from "../../scripts/lib/startProdAuth.mjs";

describe("access checks before start (launcher, npm run start)", () => {
  it("nothing to say without a password, or with one (the page asks for it)", () => {
    expect(accessWarnings({})).toEqual([]);
    expect(accessWarnings({ BOARD_API_TOKEN: "a-long-access-password" })).toEqual([]);
  });

  it("an old VITE_BOARD_API_TOKEN is not needed any more: says so, does not stop the start", () => {
    const warnings = accessWarnings({ BOARD_API_TOKEN: "same", VITE_BOARD_API_TOKEN: "same" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("VITE_BOARD_API_TOKEN 已经不用了");
  });
});
