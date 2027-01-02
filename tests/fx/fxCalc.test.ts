/** 看板汇率页的纯逻辑 + 账单 CSV / 折合文案。 */
import { describe, expect, it } from "vitest";
import { cleanPastedAmount, computeFx, feeRate, formatIn, keyToCalcKey, normalizeExpression } from "../../src/lib/fxCalc.ts";
import { billToCsv, describeCny, formatCny, type Bill } from "../../src/lib/fxApi.ts";
import { normalizeCurrency } from "../../src/fx/currencyCode.ts";
import type { RateSnapshot } from "../../src/fx/core/fx/index.ts";

const snap: RateSnapshot = {
  base: "USD",
  rates: { USD: "1", CNY: "7.2", JPY: "150", EUR: "0.9" },
  source: "live",
  fetchedAt: "2026-12-06T00:00:00Z",
};

describe("computeFx", () => {
  it("evaluates the expression and converts to each target", () => {
    const r = computeFx({ expr: "1000×3", from: "JPY", targets: ["CNY", "USD", "JPY", "KRW"], adjustments: [], snapshot: snap });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entered).toBe("3000");
    // 3000 / 150 * 7.2 = 144; JPY itself and KRW (no rate) skipped
    expect(r.rows.map((x) => [x.code, x.text])).toEqual([
      ["CNY", "144.00"],
      ["USD", "20.00"],
    ]);
    expect(r.cnyWithFee).toBeNull();
  });

  it("applies discounts and tax in order, and the card fee on CNY", () => {
    const r = computeFx({
      expr: "10000",
      from: "JPY",
      targets: ["CNY"],
      adjustments: [
        { kind: "discount", factor: "0.9" },
        { kind: "addTax", rate: "0.10" },
      ],
      snapshot: snap,
      feePercent: "1.5",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.final).toBe("9900");
    expect(r.steps).toEqual(["已按9折计算", "加 10% 税"]);
    // 9900/150*7.2 = 475.2 ; ×1.015 = 482.328 → 482.33
    expect(r.cnyWithFee).toBe("482.33");
  });

  it("reports empty / invalid / negative / unknown source", () => {
    const base = { from: "JPY", targets: ["CNY"], adjustments: [], snapshot: snap };
    expect(computeFx({ ...base, expr: "  " })).toEqual({ ok: false, reason: "empty" });
    expect(computeFx({ ...base, expr: "12abc" })).toEqual({ ok: false, reason: "invalid" });
    expect(computeFx({ ...base, expr: "(1+" })).toEqual({ ok: false, reason: "invalid" });
    expect(computeFx({ ...base, expr: "5-10" })).toEqual({ ok: false, reason: "negative" });
    expect(computeFx({ ...base, from: "KRW", expr: "5" })).toEqual({ ok: false, reason: "no_rate" });
  });

  it("normalises keypad and full-width input", () => {
    expect(normalizeExpression("1,980×3＋５00÷2")).toBe("1980*3+５00/2");
    expect(normalizeExpression("（1+2）×10％")).toBe("(1+2)*10%");
    expect(normalizeExpression("1000−200÷4")).toBe("1000-200/4");
  });

  it("computer keyboard maps onto calculator keys", () => {
    expect(["7", ".", "+", "-", "*", "x", "/", "%", "(", "Enter", "=", "Backspace", "Escape", "Delete"].map(keyToCalcKey)).toEqual([
      "7", ".", "+", "−", "×", "×", "÷", "%", "(", "=", "=", "⌫", "C", "C",
    ]);
    expect(keyToCalcKey("a")).toBeNull();
    expect(keyToCalcKey("Tab")).toBeNull();
    // 逗号是千分位，不是小数点
    expect(keyToCalcKey(",")).toBeNull();
    // 小键盘：NumLock 关着时 key 是 End / ArrowDown，按物理键认
    expect(keyToCalcKey("End", "Numpad1")).toBe("1");
    expect(keyToCalcKey("Delete", "NumpadDecimal")).toBe(".");
    expect(keyToCalcKey("Enter", "NumpadEnter")).toBe("=");
    // 中文输入法开着：key 是 Process
    expect(keyToCalcKey("Process", "Digit7")).toBe("7");
    expect(keyToCalcKey("Process", "Digit8", true)).toBe("×");
    expect(keyToCalcKey("Process", "Digit9", true)).toBe("(");
    expect(keyToCalcKey("Process", "Minus")).toBe("−");
    expect(keyToCalcKey("Process", "Equal", true)).toBe("+");
    expect(keyToCalcKey("Process", "KeyA")).toBeNull();
    expect(keyToCalcKey("Process", "Digit1", true)).toBeNull();
  });

  it("pasted prices lose currency signs and thousands separators", () => {
    expect(cleanPastedAmount("¥1,980")).toBe("1980");
    expect(cleanPastedAmount("税込 ¥12,345,678 円")).toBe("12345678");
    expect(cleanPastedAmount("US$ 19.99")).toBe("19.99");
    expect(cleanPastedAmount("１９８０×３")).toBe("1980×3");
    expect(cleanPastedAmount("hello")).toBe("");
    // 夹着文字时只取一个价格，不把几个数字拼起来
    expect(cleanPastedAmount("数量 2 ¥1,980")).toBe("1980");
    expect(cleanPastedAmount("税込 ¥12,980（税抜 ¥11,800）")).toBe("12980");
    expect(cleanPastedAmount("2026-12-08 ¥1,980")).toBe("1980");
    expect(cleanPastedAmount("注文日 2026年12月8日 合計 3,480円")).toBe("3480");
    expect(cleanPastedAmount("Qty 2 · Total USD 59.97")).toBe("59.97");
    expect(cleanPastedAmount("Item 3 pieces 25.50")).toBe("3");
    // 本身就是算式：原样留下
    expect(cleanPastedAmount("¥1,980 x 2")).toBe("1980×2");
    expect(cleanPastedAmount("(1980-180)*3")).toBe("(1980-180)*3");
    // 欧式写法
    expect(cleanPastedAmount("€1.234,56")).toBe("1234.56");
    expect(computeFx({ expr: cleanPastedAmount("¥1,980"), from: "JPY", targets: ["CNY"], adjustments: [], snapshot: snap }).ok).toBe(true);
  });

  it("fee percent: blank = none, 0–20 ok, otherwise invalid", () => {
    expect(feeRate("")).toBe("0");
    expect(feeRate("1.5")).toBe("0.015");
    expect(feeRate("25")).toBeNull();
    expect(feeRate("abc")).toBeNull();
  });

  it("formats in the currency's own decimals", () => {
    expect(formatIn("JPY", "1234.6")).toBe("¥1,235");
    expect(formatIn("USD", "12.5")).toBe("$12.50");
    expect(formatIn("TWD", "990.0000")).toBe("NT$990");
    expect(formatIn("TWD", "990.46")).toBe("NT$990.5");
  });
});

describe("currency text, CNY labels and CSV", () => {
  it("normalises currency names", () => {
    expect(normalizeCurrency("日元")).toBe("JPY");
    expect(normalizeCurrency("usd")).toBe("USD");
    expect(normalizeCurrency("???")).toBeNull();
  });

  it("describes a converted amount", () => {
    expect(formatCny("1234.5")).toBe("¥1,234.50");
    expect(describeCny({ cny: "720", rate: "0.05", rateDay: "2026-03-06", rateSource: "history", exact: true }, Date.parse("2026-12-15T00:00:00Z"))).toBe(
      "≈ ¥720.00（03-06 汇率）",
    );
    expect(describeCny({ cny: "1", rate: "1", rateDay: "x", rateSource: "same", exact: true })).toBe("");
    expect(describeCny(null)).toBe("");
    expect(describeCny({ cny: "5", rate: "0.05", rateDay: "2026-11-16", rateSource: "builtin", exact: false })).toContain("内置汇率");
  });

  it("exports CSV with BOM, escaping and the skip reason", () => {
    const bill = {
      orders: [
        {
          id: "1",
          orderNo: "A-1",
          platform: "Amazon",
          title: 'Mug, "big"',
          status: "运输中",
          day: "2026-03-06",
          currency: "JPY",
          amount: "14400",
          cny: { cny: "720", rate: "0.05", rateDay: "2026-03-06", rateSource: "history", exact: true },
        },
        { id: "2", orderNo: null, platform: "淘宝", title: "x", status: "待发货", day: "2026-03-07", currency: null, amount: null, cny: null, skipped: "no_amount" },
      ],
    } as unknown as Bill;
    const csv = billToCsv(bill);
    expect(csv.startsWith("﻿下单日期,")).toBe(true);
    const lines = csv.trim().split("\r\n");
    expect(lines[1]).toBe('2026-03-06,Amazon,A-1,"Mug, ""big""",运输中,JPY,14400,0.05,2026-03-06,720,,');
    expect(lines[2]).toMatch(/,没有金额,$/);
  });

  it("CSV: formula-looking text is neutralised, numbers are not", () => {
    const mk = (title: string, platform: string) => ({
      id: "x", orderNo: "-12", platform, title, status: "运输中", day: "2026-03-06", currency: "JPY", amount: "100",
      cny: { cny: "5", rate: "0.05", rateDay: "2026-03-06", rateSource: "history", exact: true },
    });
    const csv = billToCsv({ orders: [mk('=HYPERLINK("http://evil","点")', "@SUM(A1)"), mk("+cmd|' /C calc'!A0", "\tTab")] } as unknown as Bill);
    const [, a, b] = csv.trim().split("\r\n");
    expect(a).toBe(`2026-03-06,'@SUM(A1),-12,"'=HYPERLINK(""http://evil"",""点"")",运输中,JPY,100,0.05,2026-03-06,5,,`);
    expect(billToCsv({ orders: [{ ...mk("DEMO", "Amazon"), dayRecorded: true }] } as unknown as Bill).trim().endsWith(",没有下单日期，这是录入那天")).toBe(true);
    expect(b!.startsWith("2026-03-06,'\tTab,-12,'+cmd|' /C calc'!A0,")).toBe(true);
  });
});

describe("v2.12.0 金额里带的币种", () => {
  it("detectCurrency reads codes and symbols", async () => {
    const { detectCurrency } = await import("../../src/lib/fxCalc.ts");
    expect(detectCurrency("JP¥5,205")).toBe("JPY");
    expect(detectCurrency("JP ￥5,205")).toBe("JPY");
    expect(detectCurrency("5,205円")).toBe("JPY");
    expect(detectCurrency("CN¥88")).toBe("CNY");
    expect(detectCurrency("RMB 88")).toBe("CNY");
    expect(detectCurrency("US$19.99")).toBe("USD");
    expect(detectCurrency("$19.99")).toBe("USD");
    expect(detectCurrency("HK$120")).toBe("HKD");
    expect(detectCurrency("NT$300")).toBe("TWD");
    expect(detectCurrency("A$45")).toBe("AUD");
    expect(detectCurrency("C$45")).toBe("CAD");
    expect(detectCurrency("S$45")).toBe("SGD");
    expect(detectCurrency("R$45")).toBe("BRL");
    expect(detectCurrency("€9,90")).toBe("EUR");
    expect(detectCurrency("£12")).toBe("GBP");
    expect(detectCurrency("₩15,000")).toBe("KRW");
    expect(detectCurrency("Total EUR 59.97")).toBe("EUR");
    expect(detectCurrency("59.97 gbp")).toBe("GBP");
    expect(detectCurrency("¥1,980")).toBe(null);
    expect(detectCurrency("1980")).toBe(null);
    expect(detectCurrency("USDT 5")).toBe(null);
  });

  it("splitCurrencyInput strips the mark from typed input", async () => {
    const { splitCurrencyInput } = await import("../../src/lib/fxCalc.ts");
    expect(splitCurrencyInput("JP¥5,205")).toEqual({ code: "JPY", expr: "5,205" });
    expect(splitCurrencyInput("JP¥")).toEqual({ code: "JPY", expr: "" });
    expect(splitCurrencyInput("US$ 12×2")).toEqual({ code: "USD", expr: "12×2" });
    expect(splitCurrencyInput("¥1,980")).toEqual({ code: null, expr: "1,980" });
    expect(splitCurrencyInput("1980×3")).toBe(null);
    expect(splitCurrencyInput("JP")).toBe(null);
  });

  it("cleanPastedAmount handles the new marks", () => {
    expect(cleanPastedAmount("JP¥5,205")).toBe("5205");
    expect(cleanPastedAmount("HK$1,234.50")).toBe("1234.50");
    expect(cleanPastedAmount("合計 JP¥5,205（税込）")).toBe("5205");
    expect(cleanPastedAmount("数量 2 NT$300")).toBe("300");
  });
});

describe("evaluateAmount", () => {
  it("reads thousands separators and expressions", async () => {
    const { evaluateAmount } = await import("../../src/lib/fxCalc.ts");
    expect(evaluateAmount("5,205")).toBe("5205");
    expect(Number(evaluateAmount("1980×3"))).toBe(5940);
    expect(evaluateAmount("")).toBe(null);
    expect(evaluateAmount("abc")).toBe(null);
    expect(evaluateAmount("1-5")).toBe(null);
  });
});
