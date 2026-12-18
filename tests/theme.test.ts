import { describe, expect, it } from "vitest";
import {
  isThemePreference,
  resolveTheme,
  THEME_OPTIONS,
} from "../src/lib/theme.ts";

describe("theme preference", () => {
  it("lists 跟随系统 + four Stitch fixed palettes", () => {
    expect(THEME_OPTIONS.map((o) => o.id)).toEqual([
      "system",
      "sand",
      "ocean",
      "bamboo",
      "ink",
    ]);
    expect(THEME_OPTIONS.find((o) => o.id === "sand")?.label).toBe("经典青绿");
    expect(THEME_OPTIONS.find((o) => o.id === "ink")?.label).toBe("石墨夜间");
  });

  it("accepts known preferences including legacy slate", () => {
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("ocean")).toBe(true);
    expect(isThemePreference("slate")).toBe(true);
    expect(isThemePreference("neon")).toBe(false);
  });

  it("resolves system and legacy slate", () => {
    expect(resolveTheme("system", true)).toBe("ink");
    expect(resolveTheme("system", false)).toBe("sand");
    expect(resolveTheme("sand", true)).toBe("sand");
    expect(resolveTheme("slate", false)).toBe("ink");
  });
});
