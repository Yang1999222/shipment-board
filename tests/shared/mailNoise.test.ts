/** 没读出单号的信：哪些是广告、收据，不用人看。句子是编的，或者广告、收据通用的写法。 */
import { describe, expect, it } from "vitest";
import { mailNoise } from "../../shared/domain/mailNoise.ts";

const OUT = { en: "\nUnsubscribe | Manage your email preferences", zh: "\n退订请点这里", ja: "\n配信停止はこちら" };
const of = (subject: string, text = "", out: keyof typeof OUT = "en") => mailNoise({ subject, text: text + OUT[out] });

describe("广告", () => {
  it.each([
    ["Your body, decoded", "Get 20% off. Discount applies to the entire order. See order details. Refund policy. Free shipping on all orders. Thank you for being with us."],
    ["Last chance to save", "Place your order now. Shop today."],
    ["The new collection is here", "Shipping and delivery terms apply. Order total must exceed $50."],
    ["Get more from your order today", "Add $10 to your order now."],
  ])("%s", (subject, text) => expect(of(subject, text)).toBe("ad"));
  it("中文、日文的退订也认", () => {
    expect(of("新品上架", "全场满减，下单立减", "zh")).toBe("ad");
    expect(of("新作のお知らせ", "ご注文はお早めに", "ja")).toBe("ad");
  });
  it("没有退订的不算", () => expect(mailNoise({ subject: "New collection", text: "20% off" })).toBeNull());
});

describe("说的是真下过的单、真发出的货：不算广告", () => {
  it.each([
    "Your order is confirmed", "Your recent order", "An update on your pre-order", "Order confirmation", "Order #A1024", "Order number: 88213", "Thank you for your order", "Thanks for shopping with us",
    "Your parcel has shipped", "Your watch has been dispatched", "It's on its way", "Out for delivery", "Tracking number: see below",
    "您的订单已发货", "你的包裹到了", "订单号：甲乙丙", "已成功付款", "感谢您购买", "ご注文ありがとうございます", "ご注文番号", "発送しました", "お届け予定", "Deine Bestellung", "Ihre Sendung", "Bestellnummer",
  ])("%s", (s) => {
    expect(of(s)).toBeNull();
    expect(of("News", s)).toBeNull();
  });
});

describe("收据", () => {
  it("没提到发货的只是付了钱", () => {
    for (const s of ["Your receipt from Demo Soft", "Invoice for December", "您的收据", "領収書のご案内"]) expect(mailNoise({ subject: s, text: "Order #12 Subtotal 9.00" }), s).toBe("receipt");
  });
  it("要寄东西的收据，可能是独立站买的货：留着", () => {
    for (const t of ["We will ship it soon", "Delivery address", "收货地址", "お届け先", "Versand nach Berlin"]) expect(mailNoise({ subject: "Your receipt", text: t }), t).toBeNull();
  });
  it("正文里才提到收据的不算收据", () => expect(mailNoise({ subject: "Hello", text: "Keep this receipt" })).toBeNull());
});

it("空的不出错", () => expect(mailNoise({ subject: null, text: null })).toBeNull());
