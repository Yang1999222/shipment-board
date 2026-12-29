/** 退款信里写了退多少（v3.13.1）：四个站的写法；没到账的分清楚；说的是哪几样。信、单号、商品全是编的。 */
import { describe, expect, it } from "vitest";
import { readRefundMail, refundedGoods } from "../../shared/domain/refundMail.ts";

const read = (subject: string, body: string) => readRefundMail({ subject, body });
const ZH = `感谢您使用Amazon.co.jp。 关于您的订单（订单号：250-9600001-1000001），DEMO店铺已为您￥1,234成功办理退款，特此致信。
此退款适用于以下商品。     商品： DEMO ルーター 2.5Gポート×5 | 大きい     数量： 1     ASIN: B0DEMO0001     原因： 降低出口费用     退款详情如下：     商品退款 ￥1,234
我们将为您退款。 Visa信用卡[有效期限 01/2030]: ￥1,234 根据信用卡公司的受理时间不同，退款可能需要一些时间。`;
const EN = `Hello DEMO, We've accepted your return request. Once we've received the item below, we'll issue your refund.
Order #112-9600001-1000001
Refund subtotal  €100.00
Import fees deposit:  €19.00
Total estimated refund*  €119.00
We'll issue refund to your card within 14 days. Once we issue your refund, it may take up to 5 days.`;

describe("退了多少", () => {
  it("日亚的中文信：已经退了，原因是税费，货不用退", () => {
    expect(read("关于订单退款 250-9600001-1000001", ZH)).toEqual({ amount: 1234, currency: "JPY", loose: true, done: true, reason: "降低出口费用", kept: true });
  });
  it("收到退货申请的英文信：取「预计退款合计」，不取小计；还没到账", () => {
    expect(read("Your return of DEMO Teleprompter...", EN)).toMatchObject({ amount: 119, currency: "EUR", loose: false, done: false, reason: null, kept: false });
  });
  it.each([
    ["Your refund has been issued", "We've issued a refund of $45.67 for your order. Reason: Better price available", { amount: 45.67, currency: "USD", done: true, kept: false }],
    ["Refund issued for your order", "Total refund: £1,020.50\nReason for refund: Import fee adjustment", { amount: 1020.5, currency: "GBP", done: true, kept: true }],
    ["返金のお知らせ", "ご注文の返金処理が完了しました。\n返金額： ￥2,980\n返金理由： 商品の返品", { amount: 2980, currency: "JPY", done: true, kept: false }],
    ["Ihre Erstattung", "Die Erstattung von 49,99 EUR wurde veranlasst.", { amount: 49.99, currency: "EUR", done: true }],
    ["退款通知", "您的退款已处理。退款总额：US$12.00", { amount: 12, currency: "USD", done: true }],
    ["退货申请已批准", "收到您退回的商品后，我们会退款。退款金额：¥88.50", null],
  ] as const)("%s", (subject, body, want) => {
    if (want) expect(read(subject, body)).toMatchObject(want);
    else expect(read(subject, body)).toBeNull();
  });
  it("写了几个不一样的数、没写钱、不是退款信的，不猜", () => {
    expect(read("退款通知", "退款金额：￥100\n退款金额：￥200")).toBeNull();
    expect(read("退款通知", "退款已处理，请留意银行通知。")).toBeNull();
    expect(read("已订购：“DEMO 杯子”", ZH)).toBeNull();
    expect(read("Order confirmed | Free returns", "Refund: $10.00")).toBeNull();
  });
});

describe("说的是哪几样", () => {
  it("照名字找，截断了的也认；件数照信里的", () => {
    expect(refundedGoods(ZH, ["DEMO ルーター 2.5Gポート×5 | 大きい 青い 長い名前", "DEMO 杯子"])).toEqual([1, 0]);
    expect(refundedGoods("商品： DEMO 杯子     数量： 3", ["DEMO 杯子"])).toEqual([3]);
  });
  it("信是日文、单上是中文名：开头的牌子型号一样得最长的那个；分不出来就不选", () => {
    const body = "商品： DEMO(デモ) H7 Lite レコーダー     数量： 1";
    expect(refundedGoods(body, ["DEMO(デモ) H7 录音笔 标准版", "DEMO(デモ) H7 Lite 录音笔"])).toEqual([0, 1]);
    expect(refundedGoods(body, ["DEMO(デモ) H7 录音笔 标准版", "DEMO(デモ) H7 录音笔 套装"])).toEqual([0, 0]);
    expect(refundedGoods(body, ["DEMO 杯子", "收纳盒"])).toEqual([0, 0]);
  });
  it("一个名字是另一个的开头：信里说长的那个，只算长的", () => {
    expect(refundedGoods("商品： DEMO 杯子 大号     数量： 1", ["DEMO 杯子", "DEMO 杯子 大号"])).toEqual([0, 1]);
    expect(refundedGoods("商品： DEMO 杯子     数量： 1", ["DEMO 杯子", "DEMO 杯子 大号"])).toEqual([1, 0]);
  });
});
