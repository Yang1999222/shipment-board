/** v2.50.0 合箱计费规则（编造的价格）。 */
import { describe, expect, it } from "vitest";
import { chargeableKg, estimateConsolidation, rateText, readRate, shippingFee, type ShippingRate } from "../src/domain/shippingRate.ts";

const CUR = ["CNY", "JPY", "USD"];
const rate: ShippingRate = { currency: "CNY", firstKg: 0.5, firstFee: 30, stepKg: 0.5, stepFee: 12, serviceFee: 10 };

describe("readRate", () => {
  it("accepts empty as no rule and cleans numbers", () => {
    expect(readRate(null, CUR)).toEqual({ rate: null });
    expect(readRate({ currency: "cny", firstKg: "0.5", firstFee: "30", stepKg: 0.5, stepFee: 12.345 }, CUR)).toEqual({
      rate: { currency: "CNY", firstKg: 0.5, firstFee: 30, stepKg: 0.5, stepFee: 12.35, serviceFee: 0 },
    });
  });
  it("names the bad field", () => {
    expect(readRate({ currency: "XXX", firstKg: 1, firstFee: 1, stepKg: 1, stepFee: 1 }, CUR)).toMatchObject({ field: "rate.currency" });
    expect(readRate({ currency: "CNY", firstKg: 0, firstFee: 1, stepKg: 1, stepFee: 1 }, CUR)).toMatchObject({ field: "rate.firstKg" });
    expect(readRate({ currency: "CNY", firstKg: 1, firstFee: -1, stepKg: 1, stepFee: 1 }, CUR)).toMatchObject({ field: "rate.firstFee" });
    expect(readRate({ currency: "CNY", firstKg: 1, firstFee: 1, stepKg: "", stepFee: 1 }, CUR)).toMatchObject({ field: "rate.stepKg" });
    expect(readRate([1], CUR)).toMatchObject({ field: "rate" });
  });
});

describe("shippingFee", () => {
  it("charges the first weight, then rounds extra weight up by steps", () => {
    expect(shippingFee(rate, 0)).toBe(0);
    expect(shippingFee(rate, 0.2)).toBe(30);
    expect(shippingFee(rate, 0.5)).toBe(30);
    expect(shippingFee(rate, 0.51)).toBe(42);
    expect(shippingFee(rate, 1.0)).toBe(42);
    expect(shippingFee(rate, 1.6)).toBe(66);
    // 0.1 + 0.2 浮点误差不多收一档
    expect(shippingFee(rate, 0.1 + 0.2 + 0.7)).toBe(42);
    expect(chargeableKg(rate, 1.6)).toBe(2);
  });
});

describe("estimateConsolidation", () => {
  it("compares one box with separate parcels", () => {
    const e = estimateConsolidation(rate, [0.2, 0.4, 0.3])!;
    expect(e).toMatchObject({ weightKg: 0.9, chargeKg: 1, freight: 42, serviceFee: 10, combined: 52, separate: 90, saving: 38, counted: 3, missing: 0 });
  });
  it("can be dearer than separate, and skips parcels without weight", () => {
    const pricey: ShippingRate = { ...rate, serviceFee: 100 };
    expect(estimateConsolidation(pricey, [0.4, 0.4])!.saving).toBe(-82);
    const e = estimateConsolidation(rate, [0.4, null, undefined])!;
    expect(e).toMatchObject({ counted: 1, missing: 2, combined: 40, separate: 30 });
    expect(estimateConsolidation(rate, [null, 0])).toBeNull();
  });
  it("describes the rule", () => {
    expect(rateText(rate, () => "¥")).toBe("首重 0.5 kg ¥30，续重每 0.5 kg ¥12，合箱服务费 ¥10");
    expect(rateText({ ...rate, serviceFee: 0 }, () => "¥")).toContain("合箱不收服务费");
  });
});
