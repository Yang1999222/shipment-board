/** v2.33.0 截图识别：从识别出的文字挑字段（订单号 / 物品名称 / 金额 / 运单号 / 购物平台）。数据全是编造的。 */
import { describe, expect, it } from "vitest";
import { cleanOcrText, extractOcrFields, type OcrLine } from "../src/lib/ocrFields.ts";

let y = 0;
const L = (text: string, conf = 92): OcrLine => ({ text, conf, box: { x: 10, y: (y += 30), w: 300, h: 24 } });

describe("截图识别 · 挑字段", () => {
  it("清理识别文字：全角、中日文间空格、数字间空格、数字里的 O / l", () => {
    expect(cleanOcrText("注 文 番 号 ５０３ - 1234567 - 89O1234")).toBe("注文番号 503-1234567-8901234");
    expect(cleanOcrText("JPY 4 , 980")).toBe("JPY 4,980");
    expect(cleanOcrText("配送伝票番号：SF12345 67890123")).toBe("配送伝票番号: SF1234567890123");
  });

  it("日本亚马逊订单截图：4 项都认出来，平台按网址认出", () => {
    y = 0;
    const r = extractOcrFields([
      L("amazon.co.jp", 95),
      L("注文の詳細 · 2026年12月10日"),
      L("注文番号"),
      L("503-1234567-8901234", 93),
      L("Acme 运动表带 · 黑色", 88),
      L("数量: 1 · 販売: Amazon Japan G.K."),
      L("ご請求額(税込)"),
      L("JPY 4,980", 90),
      L("配送伝票番号"),
      L("SF1234567890123", 72),
    ]);
    const by = Object.fromEntries(r.fields.map((f) => [f.key, f]));
    expect(by.orderNo).toMatchObject({ value: "503-1234567-8901234", conf: "high" });
    expect(by.itemName).toMatchObject({ value: "Acme 运动表带 · 黑色", conf: "medium" });
    expect(by.amount).toMatchObject({ value: "4980", currency: "JPY", conf: "high" });
    expect(by.trackingNo).toMatchObject({ value: "SF1234567890123", conf: "medium", hint: "数字可能有误，请核对" });
    expect(by.platform?.value).toBe("Amazon.co.jp");
    expect(by.platform?.inferred).toBeFalsy();
    expect(by.trackingNo!.box!.y).toBeGreaterThan(by.orderNo!.box!.y);
    expect(r.missing).toEqual([]);
  });

  it("没写平台：按亚马逊订单号 + 日元推断，并标出是推断的", () => {
    y = 0;
    const r = extractOcrFields([L("注文番号: 249-7654321-1234567"), L("Demo 降噪耳机"), L("注文合計: ¥12,800"), L("お問い合わせ伝票番号 1234-5678-9012", 60)]);
    const by = Object.fromEntries(r.fields.map((f) => [f.key, f]));
    expect(by.amount).toMatchObject({ value: "12800", currency: "JPY" });
    expect(by.trackingNo).toMatchObject({ value: "1234-5678-9012", conf: "low" });
    expect(by.platform).toMatchObject({ value: "Amazon.co.jp", inferred: true, conf: "low" });
    expect(by.platform!.box).toBeUndefined();
    expect(r.missing).toEqual(["platform"]);
  });

  it("中文订单截图：商品标签、实付款、快递单号", () => {
    y = 0;
    const r = extractOcrFields([L("订单号: 1234567890123"), L("商品: Acme 机械键盘 87 键"), L("实付款 ¥ 399.00"), L("快递单号 SF1234567890")]);
    const by = Object.fromEntries(r.fields.map((f) => [f.key, f]));
    expect(by.orderNo?.value).toBe("1234567890123");
    expect(by.itemName).toMatchObject({ value: "Acme 机械键盘 87 键", conf: "high" });
    expect(by.amount).toMatchObject({ value: "399.00", currency: "CNY" });
    expect(by.trackingNo?.value).toBe("SF1234567890");
    expect(r.missing).toContain("platform");
  });

  it("什么都认不出：不编造", () => {
    y = 0;
    const r = extractOcrFields([L("今天天气不错", 40), L("12:30")]);
    expect(r.fields.filter((f) => f.key !== "itemName")).toEqual([]);
    expect(r.missing).toEqual(expect.arrayContaining(["orderNo", "amount", "trackingNo", "platform"]));
  });
});
