import { describe, expect, it } from "vitest";
import { pageWindow } from "../src/lib/pageWindow.ts";

describe("pageWindow", () => {
  it("short lists show every page", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(1, 2)).toEqual([1, 2]);
    expect(pageWindow(2, 4)).toEqual([1, 2, 3, 4]);
  });
  it("long lists keep first, last and the pages around the current one", () => {
    expect(pageWindow(1, 20)).toEqual([1, 2, "…", 20]);
    expect(pageWindow(10, 20)).toEqual([1, "…", 9, 10, 11, "…", 20]);
    expect(pageWindow(20, 20)).toEqual([1, "…", 19, 20]);
  });
  it("fills a single missing page instead of …", () => {
    expect(pageWindow(4, 20)).toEqual([1, 2, 3, 4, 5, "…", 20]);
  });
  it("no pages", () => {
    expect(pageWindow(1, 0)).toEqual([]);
  });
});
