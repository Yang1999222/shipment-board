import { describe, expect, it } from "vitest";
import { isPointsPlatform, itemsTotal, pointsStatusLabel, pointsView, pointValue } from "../src/lib/orderPoints.ts";

const base = { amount: "11000.0000", currency: "JPY", pointsUsed: null, pointsEarned: null, pointsStatus: null, preDiscountAmount: null };

describe("orderPoints", () => {
  it("设计稿那一单：抵扣前 12,000，用 1,000 pt，实付 11,000，获得 120 pt 待到账", () => {
    const v = pointsView({ ...base, pointsUsed: 1000, pointsEarned: 120, pointsStatus: "pending", preDiscountAmount: "12000.0000" });
    expect(v).toEqual({
      paid: "JPY 11,000",
      pre: "JPY 12,000",
      preIsEstimate: false,
      usedText: "1,000 pt（抵扣 JPY 1,000）",
      earned: 120,
      status: "pending",
      mismatch: "",
      hasPoints: true,
    });
  });

  it("没填抵扣前应付：日元单按实付 + 积分推算；对不上时给出差额", () => {
    expect(pointsView({ ...base, pointsUsed: 500 })).toMatchObject({ pre: "JPY 11,500", preIsEstimate: true });
    expect(pointsView({ ...base, pointsUsed: 1000, preDiscountAmount: "12500" }).mismatch).toBe("JPY 500");
    expect(pointsView(base)).toMatchObject({ pre: "", usedText: "", hasPoints: false });
  });

  it("非日元单不折算积分", () => {
    expect(pointValue("usd")).toBeNull();
    expect(pointValue("jpy")).toBe(1);
    expect(pointsView({ ...base, currency: "USD", amount: "20", pointsUsed: 300 })).toMatchObject({ usedText: "300 pt", pre: "" });
  });

  it("商品行合计、平台、状态名", () => {
    expect(itemsTotal([{ quantity: 2, unitPrice: "6000" }, { quantity: 1, unitPrice: "999", cancelled: true }], "JPY")).toBe("JPY 12,000");
    expect(itemsTotal([{ quantity: 1, unitPrice: null }], "JPY")).toBe("");
    expect(isPointsPlatform("日本亚马逊")).toBe(true);
    expect(isPointsPlatform("Amazon.co.jp")).toBe(true);
    expect(isPointsPlatform("美国亚马逊")).toBe(false);
    expect(pointsStatusLabel("received")).toBe("已到账");
    expect(pointsStatusLabel(null)).toBe("未记录");
  });
});
