import { describe, expect, it } from "vitest";
import { pageCount, slicePage } from "../src/lib/pagination.ts";

describe("pagination helpers", () => {
  it("pages a list of 20 into size 8", () => {
    const items = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(pageCount(20, 8)).toBe(3);
    const p1 = slicePage(items, 1, 8);
    expect(p1.slice).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const p3 = slicePage(items, 3, 8);
    expect(p3.slice).toEqual([17, 18, 19, 20]);
    expect(p3.page).toBe(3);
  });

  it("clamps overflow page", () => {
    const items = [1, 2, 3];
    const p = slicePage(items, 99, 8);
    expect(p.page).toBe(1);
    expect(p.slice).toEqual([1, 2, 3]);
  });
});
