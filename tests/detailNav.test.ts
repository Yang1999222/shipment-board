import { describe, expect, it } from "vitest";
import { readDetailPageId } from "../src/lib/detailNav.ts";

describe("readDetailPageId", () => {
  it("parses hash route", () => {
    expect(readDetailPageId("#/s/server-abc-def")).toBe("server-abc-def");
    expect(
      readDetailPageId(`#/s/${encodeURIComponent("server-中文")}`),
    ).toBe("server-中文");
    expect(readDetailPageId("")).toBeNull();
    expect(readDetailPageId("#/other")).toBeNull();
  });
});
