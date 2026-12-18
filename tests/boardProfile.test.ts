import { describe, expect, it } from "vitest";
import { avatarGlyph } from "../src/lib/boardProfile.ts";

describe("boardProfile", () => {
  it("picks the first CJK character for the avatar", () => {
    expect(avatarGlyph("李四 王")).toBe("李");
    expect(avatarGlyph("张三")).toBe("张");
  });

  it("falls back to a latin initial", () => {
    expect(avatarGlyph("Alex")).toBe("A");
    expect(avatarGlyph("")).toBe("用");
  });
});
