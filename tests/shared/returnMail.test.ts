/** 退货、退款、换货、取消的信只看标题认；正常的下单、发货信，商品名和顺口提到的退货政策不能让它变成退货信。标题全是编的。 */
import { describe, expect, it } from "vitest";
import { isCancelMail, isPlacedNow } from "../../shared/domain/mailItems.ts";
import { isDeliveredMail, isParcelMail } from "../../shared/domain/mailParcels.ts";
import { alsoUsual, isExchangeParcel, isReturnMail } from "../../shared/domain/returnMail.ts";
import { extractMail } from "../../src/domain/extract.ts";

const NO = "112-9600001-1000001";
const RETURNS = {
  英文: [
    "Your return of DEMO Cup", "Your refund for “DEMO Cup”", "Return request confirmed", "Your refund has been issued", `Refund issued for order ${NO}`, "Refund on your Amazon.com order",
    "We've received your return", "Drop off your return by Jan 5", "Reminder: return your item", "Advance refund issued", "Returned: “DEMO Cup”", "Return drop-off confirmed", "Your Amazon.com order return",
    "Your order has been returned and refunded", "Your package has arrived and your refund has been issued", "Return tracking number for your order", "Your return has been delivered", "Delivered: Your return", "Your order has been refunded", "Your package is being returned to the sender", `Order #${NO}: refund processed`, "Order update: your refund has been issued",
    "Your replacement order", "Your replacement has shipped", "Your replacement item is on its way", "Your exchange item is on its way", "Your request to cancel your order", "Your order could not be cancelled",
  ],
  日文: [
    "返品商品の到着と返金のお知らせ", "返品／交換リクエストを受け付けました", "返品リクエストを受け付けました", "返金のお知らせ", "ご返金について", "返品商品を受領しました", "ご注文の返品を受け付けました", `ご注文（${NO}）の返金が完了しました`, "返品期限が近づいています", "返品・返金のお知らせ",
    "交換商品を発送しました", "交換品の発送のお知らせ", "代替品を発送しました", "キャンセルリクエストを受け付けました", "ご注文のキャンセルができませんでした",
  ],
  中文: [
    "您的退货和退款申请已通过", "您的退货已收到", "您的退款已发放", "退款通知", "您的订单已退款", `订单 ${NO} 的退款已处理`, "退货申请已批准", "请在 1 月 5 日前寄回退货商品", "退回商品已送达", "您的退换货申请已通过",
    "换货商品已发货", "您的换货申请已通过", "取消申请已收到", "无法取消您的订单",
  ],
  德文: [
    "Ihre Rücksendung und Erstattung", "Ihre Rücksendung wurde bestätigt", "Ihre Erstattung für „DEMO Becher“", "Erstattung für Ihre Bestellung", "Ihre Retoure ist eingegangen", "Zugestellt: Ihre Rücksendung", "Umtausch bestätigt",
    "Ihre Ersatzlieferung wurde versandt", "Ihr Ersatzartikel ist unterwegs",
  ],
};
const NORMAL = {
  英文: [
    "Your Amazon.com order of Replacement Filter has shipped", "Your order of Return Address Stamp has shipped!", "Order confirmed: Replacement Band for DEMO Watch", "Your Replacement Filter has shipped",
    "Your package with Replacement Filter is out for delivery", "Arriving today: Replacement Filter", "Shipped: Replacement Filter", "Delivered: Replacement Filter 2 Pack", "Ordered: “DEMO Heat Exchanger”",
    "Your order: tracking and return information", "Your order confirmation and returns info", "We got your order! (Easy 90-day returns)", "Your receipt from DEMO Shop – returns accepted for 30 days",
    "Out for delivery: Noise Cancelled Headset", "Your Noise Cancelled Headset has shipped", "Your order has shipped – free returns within 30 days", "Order confirmation (easy returns & exchanges)",
    "Your order #1234 is confirmed | Free returns", "DEMO Shop: your order is on its way (30-day returns)", "Thanks for your order! Free returns for 30 days", "Order confirmed – full refund guarantee",
  ],
  日文: [
    "発送完了のお知らせ／返品についてのご案内", "【重要】ご注文内容の確認と返品ポリシー", "ご注文の確認と返品について", "商品発送のご連絡《返品・交換対応》",
    "ご注文の確認（返品・交換について）", "【返品無料】ご注文ありがとうございます", "発送のお知らせ（返品・交換は30日以内）", "ご注文の発送：交換用フィルター", "交換用フィルターのご注文確認",
    "【DEMOショップ】商品発送のお知らせ 交換用バンド", "お届け済み：交換レンズ DEMO", "交換レンズ DEMO を発送しました", "ご注文確認（キャンセル不可）",
  ],
  中文: [
    "订单已支付，支持极速退款", "订单确认和退换货须知", "订单确认（7天无理由退货）", "您的订单已发货，支持30天退换货", "订单已送达，30天内可退货", "下单成功，免费退货", "发货通知：替换滤芯（退款无忧）", "已发货：可退换滤芯", "您购买的退热贴已发货",
  ],
  德文: [
    "Danke für Ihre Bestellung! 30 Tage Rückgabe", "Bestellbestätigung und Hinweise zur Rückgabe", "Bestellung eingegangen – Informationen zur Rückgabe im Anhang",
    "Ihre Bestellung wurde versandt – kostenlose Rücksendung", "Bestellbestätigung – 30 Tage Rückgaberecht", "Ihre Bestellung mit Ersatzteilen ist unterwegs", "Versandt: Ersatzfilter DEMO",
    "Ihre Amazon.de Bestellung von Ersatzfilter DEMO wurde versandt", "Bestellt: Ersatzakku DEMO", "Zugestellt: Ersatzband DEMO",
  ],
};
const each = (sets: Record<string, string[]>) => Object.entries(sets).flatMap(([lang, list]) => list.map((s) => [lang, s] as const));

describe("说的是退货、退款、换货、取消", () => {
  it.each(each(RETURNS))("%s：%s", (_lang, subject) => {
    expect(isReturnMail(subject)).toBe(true);
    // 没有一封是「真的取消了」，也没有一封是「买的东西送到了」
    expect([isCancelMail(subject), isDeliveredMail(subject)]).toEqual([false, false]);
  });
});

describe("正常的下单、发货、送达信：商品名里带这些字、顺口提到退货政策，都不算", () => {
  it.each(each(NORMAL))("%s：%s", (_lang, subject) => expect([isReturnMail(subject), isCancelMail(subject)]).toEqual([false, false]));

  it("包裹照样认得出来", () => {
    for (const s of ["Your Replacement Filter has shipped", "Your order has shipped – free returns within 30 days", "発送のお知らせ（返品・交換は30日以内）", "您的订单已发货，支持30天退换货", "Ihre Bestellung wurde versandt – kostenlose Rücksendung"]) expect(isParcelMail(s), s).toBe(true);
    expect(isDeliveredMail("订单已送达，30天内可退货")).toBe(true);
  });
});

it("换货寄来的新包裹是要到手的；退回去的不是", () => {
  for (const s of ["Your replacement has shipped", "Your exchange item is on its way", "交換商品を発送しました", "代替品を発送しました", "换货商品已发货", "Ihre Ersatzlieferung wurde versandt"]) expect(isExchangeParcel(s), s).toBe(true);
  for (const s of ["Your return has been delivered", "Your refund has been issued", "Your replacement order", "您的退货已送达", "返品商品を受領しました", "您的换货申请已通过", "Zugestellt: Ihre Rücksendung", "已发货：“DEMO 换货贴纸”", "Your Replacement Filter has shipped"]) expect(isExchangeParcel(s), s).toBe(false);
});

it("一封信既说送到了、又说退了款：信里的单号是买的那个包裹，留着；只说退款的不留", () => {
  const read = (subject: string) => extractMail({ subject, from: "order-update@amazon.co.jp", bodyText: "Amazon.co.jp\n订单编号 250-9600001-1000001\n运单号: JD9600000001\n" }).trackingNo;
  const both = ["您的订单已送达，退款已到账", "Your order has shipped. Your refund has been issued"];
  const only = ["您的退款已到账", "Your refund has been issued", "Your return has been delivered"];
  for (const s of both) expect([isReturnMail(s), alsoUsual(s), read(s)], s).toEqual([true, true, "JD9600000001"]);
  for (const s of only) expect([isReturnMail(s), alsoUsual(s), read(s)], s).toEqual([true, false, undefined]);
});

it("下单确认信标题里提了退货政策，照样算当天下的单；真的取消了照样是取消", () => {
  for (const s of ["Order confirmed – free returns within 30 days", "Order confirmed | Free returns", "ご注文の確認（返品・交換について）", "订单确认（7天无理由退货）", "Bestellbestätigung – 30 Tage Rückgaberecht"]) expect(isPlacedNow(s), s).toBe(true);
  for (const s of ["Your return is confirmed", "Your replacement order is confirmed", "返品のご注文の確認", "订单确认：发票已开具", "Order confirmation: your invoice"]) expect(isPlacedNow(s), s).toBe(false);
  for (const s of ["Your order of Noise Cancelled Headset has been cancelled", "Your order has been cancelled", "您的订单已取消"]) expect(isCancelMail(s), s).toBe(true);
});

describe("标题分几段：有一段在说订单、付款、包裹怎么样了，退货那段没写办到哪一步的，是顺口一提", () => {
  it.each([
    "Your DEMO Store order #10023 has been placed. Need to return? See inside", "Invoice and return form for your order", "Order #77 – we're packing it now (hassle-free returns)", "Your order summary and refund policy",
    "Your card was charged for order 77; refunds take 5 days", "Your pickup is ready, bring this mail (returns desk open till 8)", "Order #10023 confirmed. Returns accepted until Jan 31", "DEMO Shop | Order 8001 | Shipped | Returns",
    "【DEMO店】ご注文を承りました／返品・交換についてはこちら", "お買い物ありがとうございました♪返品もお気軽に", "お荷物は配送中です・返品をご希望の場合", "お支払い完了のお知らせ～返品についてもご確認ください～", "ご入金を確認しました。返品条件をご確認ください",
    "订单 10023 已确认，附退货说明", "订单处理中 | 退款规则", "宝贝已发出，收到不满意可退货哦", "订单支付成功—退换货请走客服", "发票已开具，退货时请一并寄回",
    "Ihre Bestellung 10023 ist bestätigt – Rückgabe bis 31. Januar möglich", "Ihr DEMO Paket kommt morgen – kostenlose Retoure inklusive", "Rechnung und Rücksendeschein zu Ihrer Bestellung", "Ihre Bestellung ist angekommen. Umtausch? Kein Problem", "Ihre Bestellung Nr. 77 wurde an DHL übergeben · Rückgabe siehe Beileger", "Wir packen Ihre Bestellung! Umtausch bis 31.1.",
    "Your e-receipt from DEMO: keep it for returns", "ご注文91番の準備中です。変更・キャンセルは本日中に", "包裹已揽收，取消请联系客服", "Ihre Zahlung ist eingegangen. Widerruf und Rückgabe: siehe Anhang",
  ])("正常的信：%s", (s) => expect([isReturnMail(s), isCancelMail(s)]).toEqual([false, false]));

  it.each([
    // 只提了一下是哪一单
    "About your order 77: refund", "Your order 77 – refund notice", "Refund – order 8001", "ご注文について（返金のお知らせ）", "ご注文番号 8001 返品受付", "关于您的订单，退款通知", "订单 77：退款", "Bestellung 77 – Erstattung", "Ihre Bestellung 77: Gutschrift",
    // 开门见山说的就是它，后面跟着钱怎么退
    "Refund for order 91 – your card will be credited", "Return for order 91. Drop off at any shop", "ご注文 91 の返金（お支払い方法へ戻ります）", "返金額 1,980円｜お支払い方法：カード", "退款金额 100 元｜支付方式：信用卡", "Erstattung für Bestellung 91 – Zahlung unterwegs", "Rücksendung registriert – Paket im Shop abgeben",
    // 送不到、丢了、坏了
    "Your package was undeliverable. Refund information", "Your order was lost in transit – refund", "Item damaged: refund confirmation", "配達できませんでした／返金のご案内", "包裹丢失，退款说明", "您的包裹无法派送，将为您退款", "Ihr Paket konnte nicht zugestellt werden – Erstattung folgt",
    // 写了办到哪一步
    "Your order was returned by the carrier", "Your return didn't arrive yet", "Your delivered item: return approved", "Replacement for your damaged item has shipped", "商品到着のお知らせ／返金手続きのお知らせ", "商品已收到，退款已处理", "Artikel erhalten, Erstattung veranlasst",
  ])("真的在退：%s", (s) => expect(isReturnMail(s)).toBe(true));
});

describe("取消也一样：真的取消了才算", () => {
  it.each(["予約注文を承りました（キャンセルは発売日前日まで）", "ご注文確定のご案内 ※キャンセルはお早めに", "ご注文ありがとうございます（キャンセルについて）", "Order received. Cancellation possible until dispatch", "Order acknowledgement no. 77 — cancellation terms apply", "We've got your order – here's how cancellation works", "Your order has shipped and can no longer be cancelled", "下单成功（取消请联系客服）", "您的预订已确认，取消需提前3天", "DEMO旗舰店：订单已接单，如需取消请尽快", "Bestellung bestätigt (Stornierung bis Versand möglich)"])(
    "没取消：%s", (s) => expect([isCancelMail(s), isReturnMail(s)]).toEqual([false, false]));
  it.each(["Cancellation of your order – no payment was taken", "Your order cancellation. You won't be charged", "Payment failed – order cancelled", "ご注文のキャンセルについて（お支払いは発生しません）", "【キャンセル】ご注文商品は入荷しませんでした", "订单超时未支付，已自动取消", "支付超时，订单已关闭并取消", "Item cancelled from your order", "Your order 77 was cancelled. No charge", "Successful cancellation of item(s) from your Amazon.com order", "Cancellation confirmation", "ご注文商品の一部キャンセルについて", "商品キャンセルのご連絡", "您的商品缺货，订单取消", "订单 77 取消确认", "部分商品已取消", "Erfolgreiche Stornierung von Artikel(n) aus Ihrer Amazon.de Bestellung", "Stornierung Ihrer Bestellung"])(
    "取消了：%s", (s) => expect(isCancelMail(s)).toBe(true));
});
