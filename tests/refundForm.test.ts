/** 记退款的表单（v3.13.0）：币种先选好、「全退」填多少、哪几样没填要拦。数据是编的。 */
import { describe, expect, it } from "vitest";
import type { StockUnitView } from "../shared/contracts/stock.ts";
import { refundProblem, splitRefund, type RefundView } from "../shared/domain/refund.ts";
import { fullRefund, refundable, refundCurrency } from "../src/lib/refundForm.ts";

const unit = (id: string, more: Partial<StockUnitView> = {}) => ({ id, name: `DEMO ${id}`, platform: "Amazon.de", surplus: false, paid: { amount: "12.50", currency: "EUR" }, ...more }) as StockUnitView;

describe("记退款", () => {
  it("币种跟着这一单付的；没填过金额看是哪个站；都看不出就空着让人选", () => {
    expect(refundCurrency([unit("a")])).toBe("EUR");
    expect(refundCurrency([unit("a", { paid: null, platform: "Amazon.co.jp" })])).toBe("JPY");
    expect(refundCurrency([unit("a", { paid: null, platform: "某家小店" })])).toBe("");
  });

  it("「全退」= 选中的几件付的钱；有退过的、有没填金额的、换了币种的不给", () => {
    const units = [unit("a"), unit("b", { paid: { amount: "7.25", currency: "EUR" } }), unit("c", { paid: null })];
    expect(fullRefund(units, ["a", "b"], "EUR", [])).toBe("19.75");
    expect(fullRefund(units, ["a", "c"], "EUR", [])).toBe("");
    expect(fullRefund(units, ["a"], "USD", [])).toBe("");
    expect(fullRefund(units, [], "EUR", [])).toBe("");
    expect(fullRefund(units, ["a"], "EUR", [{ units: [{ id: "a" }] } as unknown as RefundView])).toBe("");
    expect(refundable([unit("a"), unit("x", { surplus: true })]).map((u) => u.id)).toEqual(["a"]);
  });

  it("少填了什么就说什么", () => {
    const ok = { amount: "12.5", currency: "EUR", day: "2026-12-01", unitIds: ["a"], back: true };
    expect(refundProblem(ok)).toBe("");
    expect(refundProblem({ ...ok, amount: "" })).toBe("请填写退款金额");
    expect(refundProblem({ ...ok, amount: "十块" })).toContain("看不出是多少");
    expect(refundProblem({ ...ok, currency: "" })).toBe("请选择退款的币种");
    expect(refundProblem({ ...ok, unitIds: [] })).toBe("选一下退的是哪几件");
    expect(refundProblem({ ...ok, back: null })).toBe("选一下货有没有退回去");
  });

  it("分到每件：按成本比例，加起来正好；日元没有小数", () => {
    expect(splitRefund("10", "EUR", [100, 300])).toEqual(["2.50", "7.50"]);
    expect(splitRefund("10", "EUR", [100, null, 300]).map(Number).reduce((a, b) => a + b, 0)).toBeCloseTo(10);
    expect(splitRefund("100", "JPY", [1, 1, 1])).toEqual(["34", "33", "33"]);
    expect(splitRefund("0.0003", "EUR", [1, 1])).toEqual(["0.0002", "0.0001"]);
  });
});
