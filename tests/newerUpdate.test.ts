import { describe, expect, it } from "vitest";
import { newerUpdate } from "../src/lib/settingsApi.ts";

describe("newerUpdate（v3.4.2）", () => {
  const at = (checkedAt: string | null) => ({ checkedAt });
  const old = at("2026-12-23T07:12:29.073Z");
  const fresh = at("2026-12-23T08:20:00.000Z");
  it("两份检查结果取较新的；没查过的不会盖掉查过的", () => {
    expect(newerUpdate(old, fresh)).toBe(fresh);
    expect(newerUpdate(fresh, old)).toBe(fresh);
    expect(newerUpdate(old, at(null))).toBe(old);
    expect(newerUpdate(null, old)).toBe(old);
    expect(newerUpdate(undefined, null)).toBeNull();
  });
});
