/** v3 算钱的规则：各件加起来必须正好等于总数；不知道的不当 0。 */
import { describe, expect, it } from "vitest";
import { centsText, feeFromRate, orderUnitCosts, saleProfit, splitCents, splitFee, toCents } from "../../shared/domain/costing.ts";
import { skuCode, skuKey, skuPrefix, slowestPlace, stockStatus } from "../../shared/domain/stock.ts";

const sum = (a: readonly (number | null)[]) => a.reduce<number>((x, y) => x + (y ?? Number.NaN), 0);

describe("金额", () => {
  it("分和文字互转，四舍五入到分，空的是 null 不是 0", () => {
    expect([toCents("12.345"), toCents("0.1"), toCents(-3.5), toCents("7"), toCents(".5")]).toEqual([1235, 10, -350, 700, 50]);
    expect([toCents(""), toCents(null), toCents("abc"), toCents(".")]).toEqual([null, null, null, null]);
    expect([centsText(1235), centsText(-5), centsText(0), centsText(null)]).toEqual(["12.35", "-0.05", "0.00", null]);
  });

  it("分摊：任何总数、任何比例，各份加起来都正好等于总数", () => {
    expect(splitCents(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitCents(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(splitCents(5, [0, 0])).toEqual([3, 2]);
    // 退款比那一件的成本还多：成本是负的，按 0 分，不会分出负的收入
    expect(splitCents(300, [-30, 50])).toEqual([0, 300]);
    expect(splitCents(300, [-50, 50, 100])).toEqual([0, 100, 200]);
    expect(splitCents(300, [-50, -10])).toEqual([150, 150]);
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 500; i++) {
      const w = Array.from({ length: 1 + rnd(12) }, () => rnd(9999));
      const total = rnd(1_000_000) - 200_000;
      expect(sum(splitCents(total, w))).toBe(total);
    }
  });

  it("费用按商品价比例；箱里有件没价格就按件数平分并说明", () => {
    expect(splitFee(3000, [10000, 20000])).toEqual({ shares: [1000, 2000], byCount: false });
    expect(splitFee(3000, [10000, null])).toEqual({ shares: [1500, 1500], byCount: true });
  });

  it("一单多种商品：按标价摊实付；有一行没标价按件数；没有实付用标价；都没有是未填", () => {
    const a = { id: "a", quantity: 1, unitPrice: 3000 };
    const b = { id: "b", quantity: 2, unitPrice: 1000 };
    const none = () => null;
    expect([...orderUnitCosts([a, b], 40000, none).values()]).toEqual([[24000], [8000, 8000]]);
    expect([...orderUnitCosts([a, { ...b, unitPrice: null }], 40000, none).values()]).toEqual([[13334], [13333, 13333]]);
    expect([...orderUnitCosts([a, { ...b, unitPrice: null }], null, (l) => (l.unitPrice == null ? null : l.unitPrice * 5)).values()]).toEqual([[15000], [null, null]]);
  });

  it("利润：组合用整组；没填成本是不知道；退货只亏手续费和运费；取消是 0", () => {
    const s = { price: 50000, platformFee: 300, shippingFee: 1200 };
    expect(saleProfit({ ...s, status: "expected", costs: [20000, 10000] })).toBe(18500);
    expect(saleProfit({ ...s, status: "realized", costs: [20000, null] })).toBeNull();
    expect(saleProfit({ ...s, status: "returned", costs: [20000] })).toBe(-1500);
    expect(saleProfit({ ...s, status: "cancelled", costs: [20000] })).toBe(0);
    expect([feeFromRate(50000, "0.6"), feeFromRate(50000, null)]).toEqual([300, 0]);
  });
});

describe("库存状态和商家编码", () => {
  it("显示的状态：卖出、出库、上架优先于位置；多个包裹按最慢的", () => {
    expect([stockStatus("transit", "listed"), stockStatus("inhand", "unlisted"), stockStatus("inhand", "sold")]).toEqual(["listed", "inhand", "sold"]);
    expect(slowestPlace(["inhand", "transit"])).toBe("transit");
    expect(slowestPlace([])).toBeNull();
  });

  it("编码：四站前缀、年月、三位序号；写法不同也认得出", () => {
    expect(["Amazon.co.jp", "Amazon.de", "Amazon.co.uk", "Amazon.com", "其他"].map(skuPrefix)).toEqual(["JP", "DE", "UK", "US", "XX"]);
    expect(skuCode("JP", "2026-12-22", 31)).toBe("JP2612-031");
    expect(skuKey(" ｊｐ2612－031 ")).toBe("JP2612-031");
  });
});
