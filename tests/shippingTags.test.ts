import { describe, expect, it } from "vitest";
import { matchKeyword, parseKeywords, presetOf, SHIPPING_PRESETS, shippingConflicts } from "../src/domain/shippingTags.ts";

describe("shippingTags domain (v2.44.0)", () => {
  it("has the six presets with unique keys and icons", () => {
    expect(SHIPPING_PRESETS.map((p) => p.name)).toEqual(["带电", "易碎", "需加固", "液体", "需合箱", "已保价"]);
    expect(new Set(SHIPPING_PRESETS.map((p) => p.icon)).size).toBe(6);
    expect(presetOf("liquid")?.name).toBe("液体");
    expect(presetOf("nope")).toBeNull();
    expect(presetOf(null)).toBeNull();
  });

  it("parses keywords: separators, trim, dedupe (case-insensitive), length and count limits", () => {
    expect(parseKeywords("电池，充电宝、 Battery ;battery\n power  bank")).toEqual(["电池", "充电宝", "Battery", "power bank"]);
    expect(parseKeywords(["a", " ", "a"])).toEqual(["a"]);
    expect(parseKeywords("x".repeat(21))).toEqual([]);
    expect(parseKeywords(Array.from({ length: 40 }, (_, i) => `k${i}`))).toHaveLength(30);
    expect(parseKeywords(42)).toEqual([]);
  });

  it("matches across item names, ignoring case and full-width", () => {
    expect(matchKeyword(["Acme ＢＡＴＴＥＲＹ pack"], ["battery"])).toBe("battery");
    expect(matchKeyword(["Demo 杯子", "Acme 充电宝"], ["电池", "充电宝"])).toBe("充电宝");
    expect(matchKeyword(["Demo 杯子"], [])).toBeNull();
  });

  it("flags liquid + battery in one box", () => {
    expect(shippingConflicts([["liquid"], ["battery", null]])).toHaveLength(1);
    expect(shippingConflicts([["liquid", "battery"]])[0]).toContain("拆开分寄");
    expect(shippingConflicts([["liquid"], ["fragile"]])).toEqual([]);
    expect(shippingConflicts([])).toEqual([]);
  });
});
