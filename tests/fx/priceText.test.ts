/** v3.12.0 粘贴价格：认是多少、哪种货币，和放进计算器的规矩。价格都是编的。 */
import { describe, expect, it } from "vitest";
import { cleanPastedAmount, computeFx, detectCurrency, formatIn, formatPlain, insertPasted, normalizeExpression, placeOf, readPrice, toggleSign, CURRENCIES } from "../../src/lib/fxCalc.ts";
import type { RateSnapshot } from "../../src/fx/core/fx/index.ts";

const read = (text: string, now = "USD") => {
  const r = readPrice(text, now);
  return r && [r.expr, r.code, r.other];
};

describe("readPrice", () => {
  it("四个亚马逊站点上复制的写法", () => {
    expect(read("$19.99")).toEqual(["19.99", "USD", null]);
    expect(read("$19.99$19.99")).toEqual(["19.99", "USD", null]);
    expect(read("$19\n99", "CNY")).toEqual(["19.99", "USD", null]);
    expect(read("$1,299 99", "CNY")).toEqual(["1299.99", "USD", null]);
    expect(read("£24.50")).toEqual(["24.50", "GBP", null]);
    expect(read("19,99 €")).toEqual(["19.99", "EUR", null]);
    expect(read("19,99€")).toEqual(["19.99", "EUR", null]);
    expect(read("1.234,56 €")).toEqual(["1234.56", "EUR", null]);
    expect(read("1.980 €")).toEqual(["1980", "EUR", null]);
    expect(read("1 234,56 €")).toEqual(["1234.56", "EUR", null]);
    expect(read("1 234,56 €")).toEqual(["1234.56", "EUR", null]);
    expect(read("￥1,980 税込")).toEqual(["1980", "JPY", null]);
    expect(read("1,980円")).toEqual(["1980", "JPY", null]);
  });

  it("只有一个「¥」：看得出来的直接定，看不出来的先猜、写明还可能是哪个", () => {
    expect(read("¥19.90")).toEqual(["19.90", "CNY", null]); // 日元没有小数
    expect(read("券后 ¥199")).toEqual(["199", "CNY", null]);
    expect(read("参考価格：￥880")).toEqual(["880", "JPY", null]);
    expect(read("ポイント ￥880")).toEqual(["880", "JPY", null]);
    expect(read("￥1,980")).toEqual(["1980", "JPY", "CNY"]);
    expect(read("￥1,980", "CNY")).toEqual(["1980", "JPY", "CNY"]);
    // 没有千分位的：现在选着人民币就还是人民币
    expect(read("¥880", "CNY")).toEqual(["880", "CNY", "JPY"]);
    expect(read("¥880", "JPY")).toEqual(["880", "JPY", "CNY"]);
    expect(read("¥880", "GBP")).toEqual(["880", "JPY", "CNY"]);
  });

  it("没写币种的不猜；几种货币写在一起的，听价格旁边那个的", () => {
    expect(read("1980")).toEqual(["1980", null, null]);
    expect(read("19,99")).toEqual(["19.99", null, null]);
    expect(read("你好")).toBeNull();
    expect(read("")).toBeNull();
    expect(read("€20.00（约 US$23）")).toEqual(["20.00", "EUR", null]);
    expect(read("数量 2 €19.99")).toEqual(["19.99", "EUR", null]);
    expect(read("¥5,205 JPY", "CNY")).toEqual(["5205", "JPY", null]);
    expect(read("Preis 19,99 inkl. MwSt.")).toEqual(["19.99", "EUR", null]);
    expect(read("¥1,980 x 2")).toEqual(["1980×2", "JPY", "CNY"]);
  });

  it("「美元」「港元」里的「元」不是人民币", () => {
    expect(["100美元", "100港元", "100欧元", "100澳元", "100加元", "100韩元", "100新加坡元", "100日元", "100元", "100澳门元"].map(detectCurrency)).toEqual([
      "USD", "HKD", "EUR", "AUD", "CAD", "KRW", "SGD", "JPY", "CNY", "MOP",
    ]);
    expect(["RM 45", "Rp 150.000", "20 euro", "CHF 12.50", "DRM 45"].map(detectCurrency)).toEqual(["MYR", "IDR", "EUR", "CHF", null]);
    expect(cleanPastedAmount("Rp 150.000")).toBe("150000");
  });
});

describe("计算器", () => {
  it("手打的「19,99」是小数，「1,980」是千分位", () => {
    expect(normalizeExpression("19,99")).toBe("19.99");
    expect(normalizeExpression("1.234,56×2")).toBe("1234.56*2");
    expect(normalizeExpression("1,980+12,345,678")).toBe("1980+12345678");
    expect(normalizeExpression("1,234.56")).toBe("1234.56");
  });

  it("粘贴：接在运算符后面的插进去，接在数字后面的当新的一笔", () => {
    expect(insertPasted("", "1980", [0, 0])).toBe("1980");
    expect(insertPasted("100+", "1980", [4, 4])).toBe("100+1980");
    expect(insertPasted("100", "1980", [3, 3])).toBe("1980");
    expect(insertPasted("100", "1980", [0, 0])).toBe("1980");
    expect(insertPasted("100+50", "1980", [4, 6])).toBe("100+1980");
    expect(insertPasted("100+", "1980", [4, 4], true)).toBe("1980");
  });

  it("+/−：点两下变回来", () => {
    for (const [from, to] of [["100", "−100"], ["1700−1533.63", "1700+1533.63"], ["1700×5", "1700×(−5)"], ["(5", "(−5"], ["1,980", "−1,980"], ["50%", "−50%"], ["", "−"]]) {
      expect(toggleSign(from!), from).toBe(to);
      expect(toggleSign(to!), to).toBe(from);
    }
    expect(toggleSign("(1+2)")).toBe("(1+2)");
    expect(toggleSign("5×−3")).toBe("5×3");
  });

  it("负数能换算，要开了才行；大字只写数字", () => {
    const snapshot: RateSnapshot = { base: "USD", rates: { USD: "1", CNY: "7.2", JPY: "150" }, source: "live", fetchedAt: "2026-12-28T00:00:00Z" };
    const base = { from: "USD", targets: ["CNY"], adjustments: [], snapshot };
    expect(computeFx({ ...base, expr: "−10" })).toEqual({ ok: false, reason: "negative" });
    expect(computeFx({ ...base, expr: "−" })).toEqual({ ok: false, reason: "empty" });
    const r = computeFx({ ...base, expr: "−10", allowNegative: true });
    expect(r.ok && formatPlain("CNY", r.rows[0]!.value)).toBe("−72.00");
    expect(r.ok && formatIn("CNY", r.rows[0]!.value)).toBe("−¥72.00");
    expect(formatPlain("JPY", "1980.4")).toBe("1,980");
  });

  it("每种货币都写得出是哪里的", () => {
    expect(CURRENCIES.filter((c) => !placeOf(c.code)).map((c) => c.code)).toEqual([]);
  });
});
