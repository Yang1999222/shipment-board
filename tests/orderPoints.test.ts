import { describe, expect, it } from "vitest";
import { isPointsPlatform, itemsTotal, pointsStatusLabel, pointsView, pointValue, readPaid, startCurrency } from "../src/lib/orderPoints.ts";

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

  it("填实付时能选币种：先按订单登记的，没登记看哪个亚马逊站，都没有就空着", () => {
    expect(startCurrency({ currency: "jpy", platform: "Amazon.com" })).toBe("JPY");
    expect(startCurrency({ currency: null, platform: "Amazon.de" })).toBe("EUR");
    expect(startCurrency({ currency: null, platform: "某家小店" })).toBe("");
  });

  it("金额、币种改了哪个都存；没选币种、看不出是多少的不存，说清楚", () => {
    const none = { amount: null, currency: null };
    expect(readPaid(none, "35.90", "EUR")).toEqual({ changed: { amount: "35.9", currency: "EUR" } });
    expect(readPaid(none, "35.90", "")).toEqual({ error: "请选择实付金额的币种" });
    expect(readPaid(none, "三十", "EUR")).toHaveProperty("error");
    // 只改币种也算改了；什么都没动、只是替人先选了币种的不算
    expect(readPaid({ amount: "20.0000", currency: "USD" }, "20", "EUR")).toEqual({ changed: { amount: "20", currency: "EUR" } });
    expect(readPaid({ amount: "20.0000", currency: "USD" }, "20", "USD")).toEqual({ changed: null });
    expect(readPaid(none, "", "USD")).toEqual({ changed: null });
    expect(readPaid({ amount: "20", currency: "USD" }, "", "USD")).toEqual({ changed: { amount: null, currency: "USD" } });
  });
});
