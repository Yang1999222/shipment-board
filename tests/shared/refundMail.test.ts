/** 退款信里写了退多少（v3.14.0）：四个站的写法；没到账的分清楚；说的是哪几样。信、单号、商品全是编的。 */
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

describe("分开写的几项、退不成的、数写得特别的", () => {
  const sum = (subject: string, body: string) => { const r = read(subject, body); return r && [r.amount, r.currency]; };
  it.each([
    ["Your refund was issued", "Item Refund: $20.00\nItem Tax: $1.60\nShipping: $3.00\nYou'll see $24.60 on your statement."],
    ["Your refund was issued", "Subtotal refund: $20.00\nTax refund: $1.60"],
    ["Your refund was issued", "We've issued a refund of $20.00 for the item and $1.60 for tax."],
    ["Your refund was issued", "We've issued a refund of $20.00 for the item.\nItem subtotal: $20.00\nTax: $1.60"],
    ["Your refund was issued", "$10.00 has been refunded to your gift card and $15.99 to your card."],
    ["Your refund was issued", "We've refunded $10.00 to your gift card balance.\nWe've refunded $10.00 to your Visa."],
    ["Your refund was issued", "DEMO Lamp refund: $10.00\nDEMO Cup refund: $10.00"],
    ["Your refund was issued", "Tax refund $1.60"],
    ["Ihre Erstattung", "Erstattung Artikel: 20,00 €\nErstattung: 3,99 €"],
    ["Ihre Erstattung", "Steuererstattung: 3,20 €\nVersandkostenerstattung: 3,20 €"],
    ["返金のお知らせ", "Amazonギフトカードへの返金額: ￥500\nクレジットカードへの返金額: ￥500"],
    ["返金のお知らせ", "送料の返金: ￥410"],
    ["退款通知", "退款：￥1,000\n运费：￥200\n税：￥100\n共退回￥1,300"],
    ["退款通知", "税费退款：￥100"],
    ["返金のお知らせ", "ギフトカードに￥2,000を返金しました。\n商品の返金額： ￥2,000\n税の返金額： ￥300"],
    ["退款通知", "已为您￥900退款至礼品卡。\n商品：￥900\n运费：￥400"],
  ])("只写了其中一部分的，不当成整笔：%s｜%s", (subject, body) => expect(read(subject, body)).toBeNull());
  it("一句话里的数和合计对不上，不猜；合计和分项都写了，取合计", () => {
    expect(read("Your refund was issued", "We've issued a refund of $20.00.\nItem Refund: $20.00\nItem Tax Refund: $1.60\nRefund total: $21.60")).toBeNull();
    expect(sum("Your refund was issued", "Item Refund: $20.00\nItem Tax Refund: $1.60\nRefund total: $21.60")).toEqual([21.6, "USD"]);
    expect(sum("Ihre Erstattung", "Erstattung auf Geschenkgutschein: 5,00 €\nErstattung auf Kreditkarte: 20,99 €\nGesamterstattung: 25,99 €")).toEqual([25.99, "EUR"]);
    expect(sum("退款通知", "退款小计：￥1,000\n退款税费：￥100\n退款合计：￥1,100")).toEqual([1100, "JPY"]);
    expect(sum("Your refund was issued", "We've issued your refund of $25.99.\nItem Refund: $23.99\nItem Tax Refund: $2.00\nVisa: $25.99")).toEqual([25.99, "USD"]);
    expect(sum("Refund confirmation", "Refund amount: £25.99\nItem price: £23.99\nPostage: £2.00")).toEqual([25.99, "GBP"]);
    expect(sum("返金のお知らせ", "返金額: ￥1,610\n商品の返金額: ￥1,200\n送料の返金: ￥410")).toEqual([1610, "JPY"]);
    expect(sum("返金のお知らせ", "返金額: ￥1,000\nAmazonポイントでの返金: 200ポイント")).toEqual([1000, "JPY"]);
  });
  it("整笔都退到礼品卡的、分项加起来正好的，照读", () => {
    expect(sum("Your refund was issued", "$25.99 has been refunded to your gift card.\nItem Refund: $23.99\nItem Tax Refund: $2.00")).toEqual([25.99, "USD"]);
    expect(sum("Your refund was issued", "$25.99 has been refunded to your gift card.")).toEqual([25.99, "USD"]);
    expect(sum("退款通知", "已为您￥1,100成功办理退款。\n商品退款：￥1,000\n运费退款：￥200\n手续费：-￥100")).toEqual([1100, "JPY"]);
  });
  it("先写全额、再扣掉一笔的，全额不是到手的数", () => {
    expect(read("Your refund was issued", "Refund amount: $30.00\nRestocking fee: -$6.00\nNet refund to card: $24.00")).toBeNull();
    expect(read("Your refund was issued", "Refund amount: $30.00\nRestocking fee: $6.00\nNet refund to card: $24.00")).toBeNull();
    expect(read("Your refund was issued", "We've issued a refund of $30.00 for the item.\nItem refund: $30.00\nReturn shipping: -$6.00\nVisa: $24.00")).toBeNull();
    expect(read("返金のお知らせ", "返金額: ￥3,000\n手数料: -￥300\nお振込額: ￥2,700")).toBeNull();
    expect(read("Ihre Erstattung", "Erstattungsbetrag: 25,99 €, abzüglich Rücksendekosten 4,99 €")).toBeNull();
    expect(sum("Ihre Erstattung", "Erstattungsbetrag: 25,99 € abzüglich Rücksendekosten 4,99 €. Wir haben 21,00 € erstattet.")).toEqual([21, "EUR"]);
  });
  it("退不成的、要收回的、说手续费的，不是退款", () => {
    expect(read("Your refund request was declined", "Refund amount: $25.99")).toBeNull();
    expect(read("About your refund request", "We're unable to issue a refund of $25.99 for this item.")).toBeNull();
    expect(read("Reminder: return your item", "If you don't return it by Jan 5, your refund of $25.99 will be reversed.")).toBeNull();
    expect(read("返品について", "1,000円の返金手数料がかかる場合があります。")).toBeNull();
    expect(sum("We were unable to deliver your package - refund issued", "You don't need to return it and we've issued a refund of $25.99.")).toEqual([25.99, "USD"]);
    expect(sum("Your refund was issued", "Item: DEMO Wireless Mouse\nRefund: $25.99\nVisa - $25.99")).toEqual([25.99, "USD"]);
    expect(sum("Your refund was issued", "We've issued a refund of $25.99. If you have not received your refund of $25.99 in 5 days, contact us.")).toEqual([25.99, "USD"]);
  });
  it("千位用空格隔开的，不能只读后半截或前半截", () => {
    expect(read("Ihre Erstattung", "Wir haben Ihnen 1 234,56 € erstattet.")).toBeNull();
    expect(read("Ihre Erstattung", "Die Erstattung von EUR 1 234,56 wurde veranlasst.")).toBeNull();
    expect(sum("Ihre Erstattung", "Wir haben Ihnen 1.234,56 € erstattet.")).toEqual([1234.56, "EUR"]);
  });
  it("名目一列、金额一列的，分不清哪个是合计；一行名目一行金额的认得", () => {
    expect(read("Your refund was issued", "Item refund\nTax refund\nRefund total\n$20.00\n$1.60\n$21.60")).toBeNull();
    expect(read("Your refund was issued", "Item refund\nRestocking fee\nTotal refund\n$20.00\n-$2.00\n$18.00")).toBeNull();
    expect(sum("Your refund was issued", "Order total\n$59.99\nRefund total\n$25.99\nTax\n$2.00")).toEqual([25.99, "USD"]);
  });
  it.each([
    ["Ihre Rücksendung", "Der Betrag von 25,99 € wird Ihnen erstattet, nachdem wir den Artikel erhalten haben.\nErstattungsbetrag: 25,99 €", false],
    ["Ihre Rücksendung", "Nach Erhalt der Rücksendung wird der Betrag erstattet.\nErstattungsbetrag: 25,99 €", false],
    ["Ihre Erstattung", "Wir haben Ihnen 25,99 € erstattet.", true],
    ["您的退货申请已通过", "您的退货申请已通过，我们将为您￥1,200退款。", false],
    ["返金のお知らせ", "返金の手続きを行いました。\n返金額: ￥1,200", true],
    ["返金のお知らせ", "￥1,200を返金いたします。商品が到着後の手続きです。", false],
  ] as const)("到没到账：%s｜%s", (subject, body, done) => expect(read(subject, body)).toMatchObject({ done }));
  it("「消费者」「免费」不是费用：货是退回去的", () => {
    const why = (reason: string) => read("退款通知", `您的退款已处理。退款总额：US$12.00\n原因：${reason}`)!.kept;
    expect(["消费者退货", "免费退货", "地址输入错误"].map(why)).toEqual([false, false, false]);
    expect(["运费差价", "降低出口费用", "进口税"].map(why)).toEqual([true, true, true]);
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
  it("开头一样、后面才不一样的：信里写全了就分得开，截断了分不出来就不选", () => {
    const [black, white] = ["DEMO Wireless Mouse with USB Receiver Black", "DEMO Wireless Mouse with USB Receiver White"];
    expect(refundedGoods(`Item: ${black}\nQuantity: 1`, [black, white])).toEqual([1, 0]);
    expect(refundedGoods(`${black}\nQuantity: 1\n${white}\nQuantity: 2`, [black, white])).toEqual([1, 2]);
    expect(refundedGoods("Item: DEMO Wireless Mouse with...\nQuantity: 1", [black, white])).toEqual([0, 0]);
    expect(refundedGoods("商品： DEMO 杯子 480ml     数量： 1", ["DEMO 杯子 480ml", "DEMO 杯子 480ml"])).toEqual([0, 0]);
  });
  it("短名字夹在别的词、别的商品名里的不算", () => {
    expect(refundedGoods("Hello from the team.\nItem: Desk Lamp Warm Light\nQuantity: 1", ["Tea", "Desk Lamp Warm Light"])).toEqual([0, 1]);
    expect(refundedGoods("商品： DEMO 蓝牙耳机     数量： 1", ["耳机", "DEMO 蓝牙耳机"])).toEqual([0, 1]);
    expect(refundedGoods("DEMO 台灯 A1\nQty 1\nDEMO 台灯 A1 Pro\nQty 1", ["DEMO 台灯 A1", "DEMO 台灯 A1 Pro"])).toEqual([1, 1]);
  });
  it("件数只看它自己的；信里没写几件的，说不准是几件", () => {
    expect(refundedGoods("DEMO Lamp Alpha\n$10.00\nDEMO Cup Beta\nQuantity: 3", ["DEMO Lamp Alpha", "DEMO Cup Beta"])).toEqual([null, 3]);
    expect(refundedGoods("Refund for DEMO Lamp Alpha.\nItem: DEMO Lamp Alpha\nQuantity: 2", ["DEMO Lamp Alpha", "DEMO 杯子"])).toEqual([2, 0]);
    expect(refundedGoods("Item: DEMO Wireless\nMouse with USB Receiver\nQuantity: 2", ["DEMO Wireless Mouse with USB Receiver", "DEMO 杯子"])).toEqual([2, 0]);
  });
});
