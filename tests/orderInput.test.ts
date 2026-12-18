import { describe, expect, it } from "vitest";
import { checkOrderFields, parseAmountText, parseLooseDay, parseOrderedAt } from "../src/domain/orderInput.ts";

describe("order input", () => {
  it("reads days the way people write them", () => {
    expect(parseLooseDay("2026-12-05")).toBe("2026-12-05");
    expect(parseLooseDay("2026/12/5")).toBe("2026-12-05");
    expect(parseLooseDay("2026年12月5日 (土)")).toBe("2026-12-05");
    expect(parseLooseDay("２０２６－１２－０５")).toBe("2026-12-05");
    expect(parseLooseDay("2026-12-10～12-12")).toBe("2026-12-10");
    expect(parseLooseDay("2026-02-30")).toBeNull();
    expect(parseLooseDay("下周")).toBeNull();
  });

  it("turns 下单时间 into an instant (Shanghai when no zone)", () => {
    expect(parseOrderedAt("2026-12-05")).toBe("2026-12-04T16:00:00.000Z");
    expect(parseOrderedAt("2026年12月5日 14:30")).toBe("2026-12-05T06:30:00.000Z");
    expect(parseOrderedAt("2026-12-05T01:02:03.000Z")).toBe("2026-12-05T01:02:03.000Z");
    expect(parseOrderedAt("2026-12-10～12-12")).toBe("2026-12-09T16:00:00.000Z");
    expect(parseOrderedAt("yesterday")).toBeNull();
  });

  it("reads amounts with separators and currency marks", () => {
    expect(parseAmountText("1,299")).toEqual({ amount: "1299", currency: null });
    expect(parseAmountText("¥ 3,980")).toEqual({ amount: "3980", currency: null });
    expect(parseAmountText("$12.50")).toEqual({ amount: "12.5", currency: "USD" });
    expect(parseAmountText("12.5 usd")).toEqual({ amount: "12.5", currency: "USD" });
    expect(parseAmountText("3980円")).toEqual({ amount: "3980", currency: "JPY" });
    expect(parseAmountText("HK$ 88")).toEqual({ amount: "88", currency: "HKD" });
    expect(parseAmountText("€9,99")).toBeNull(); // ambiguous comma decimal → refuse, not 999
    expect(parseAmountText("１２３４")).toEqual({ amount: "1234", currency: null });
    expect(parseAmountText(18)).toEqual({ amount: "18", currency: null });
    expect(parseAmountText(Number.NaN)).toBeNull();
    expect(parseAmountText("NaN")).toBeNull();
    expect(parseAmountText("-5")).toBeNull();
    expect(parseAmountText("12 和 13")).toBeNull();
  });

  it("checks an order body field by field", () => {
    expect(checkOrderFields({ orderedAt: "2026-12-10～12-12" })).toMatchObject({ ok: true, orderedAt: "2026-12-09T16:00:00.000Z" });
    expect(checkOrderFields({ orderedAt: "随便" })).toMatchObject({ ok: false, field: "orderedAt" });
    expect(checkOrderFields({ expectedDeliveryDate: "12月10日" })).toMatchObject({ ok: false, field: "expectedDeliveryDate" });
    expect(checkOrderFields({ amount: "NaN" })).toMatchObject({ ok: false, field: "amount" });
    expect(checkOrderFields({ amount: "$12" })).toEqual({ ok: true, amount: "12", currency: "USD" });
    expect(checkOrderFields({ amount: "$12", currency: "jpy" })).toEqual({ ok: true, amount: "12", currency: "JPY" });
    expect(checkOrderFields({ currency: "火星币" })).toMatchObject({ ok: false, field: "currency" });
    expect(checkOrderFields({ amount: "", orderedAt: null })).toEqual({ ok: true, amount: null, orderedAt: null });
    expect(checkOrderFields({})).toEqual({ ok: true });
  });
});
