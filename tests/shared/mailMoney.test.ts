/** 邮件里的实付金额：哪个是合计、退款不算、一封信几个订单分开取。单号、金额、商品全是编的。 */
import { describe, expect, it } from "vitest";
import { isOrderConfirmation } from "../../shared/domain/mailItems.ts";
import { findTotalAmount, readMailMoney } from "../../shared/domain/money.ts";
import { extractMail } from "../../src/domain/extract.ts";

const A = "250-0000001-0000001";
const B = "250-0000002-0000002";
const C = "250-0000003-0000003";
const read = (body: string, subject = "") => [...readMailMoney({ subject, body }).values()][0]!;
const jpy = (amount: number) => ({ amount, currency: "JPY" });
const eur = (amount: number) => ({ amount, currency: "EUR" });

describe("哪个是实付", () => {
  it.each<[string, string, { amount: number; currency: string } | null]>([
    ["日亚中文发货信，挤在一行", "* DEMO 保温杯 数量: 1 1234 JPY 总价 1234 JPY", jpy(1234)],
    ["日亚中文发货信，分行", "* DEMO 保温杯\n数量: 1\n1,234 JPY\n\n总价\n1,234 JPY", jpy(1234)],
    ["请款额比订单合计可信", "注文合計: ¥5,000\nポイント: -¥300\nご請求額: ¥4,700", jpy(4700)],
    ["小计 + 押金 + 合计：取合计", "Grand subtotal €40.00\nImport fees deposit: €5.90\nOrder Total: €45.90", eur(45.9)],
    ["Total estimated 和小计、押金对得上", "Grand subtotal €40.00\nImport fees deposit: €5.90\nTotal estimated: €45.90", eur(45.9)],
    ["Total estimated 含运费，比小计多", "Subtotal: €40.00\nTotal estimated €46.50", eur(46.5)],
    ["几个 Total，等于小计加押金的那个才是", "Total: €40.00\nSubtotal €40.00\nImport Fees Deposit €5.90\nTotal: €45.90", eur(45.9)],
    ["德语", "Zwischensumme: EUR 30,00\nGesamtbetrag der Bestellung: EUR 1.034,90", eur(1034.9)],
    ["税前合计、商品合计、省了多少都不算", "Items Total: $20.00\nTotal before tax: $22.00\nTotal savings: $3.00\nGrand Total: $23.10", { amount: 23.1, currency: "USD" }],
    ["预估税不是合计", "Total estimated tax to be collected: $0.00", null],
    ["商品合計不是整单", "商品合計: ¥900", null],
    ["没写币种", "合計 5,000", null],
    ["名目一列、金额一列，分不清", "Subtotal\nTotal\n€40.00\n€45.90", null],
  ])("%s", (_, body, want) => {
    expect(findTotalAmount(body)).toEqual(want);
    expect(read(body).paid).toEqual(want);
  });

  it("拿不准的不给，写成线索", () => {
    expect(read("Grand subtotal €40.00\nImport fees deposit: €5.90")).toMatchObject({ paid: null, maybe: [{ amount: 45.9, what: "小计加进口费押金" }] });
    expect(read("Subtotal €40.00\nImport fees deposit: €5.90\nTotal: €40.00")).toMatchObject({ paid: null, maybe: [{ amount: 45.9 }, { amount: 40, what: "合计" }] });
    expect(read("Order Total: $50.00\nGift Card Amount: -$20.00\nGrand Total: $30.00")).toMatchObject({ paid: null, maybe: [{ amount: 50, what: "合计加回礼品卡" }, { amount: 30 }] });
    expect(read("Order Total: $50.00\nGrand Total: $0.00")).toMatchObject({ paid: null, maybe: [{ amount: 50 }] });
    expect(read("Total estimated: €45.90")).toMatchObject({ paid: null, maybe: [{ amount: 45.9, what: "预计合计" }] });
    expect(read("合计: ¥100\n合计: ¥200")).toMatchObject({ paid: null, maybe: [{ amount: 100 }, { amount: 200 }] });
  });
});

describe("退款、取消的信", () => {
  it.each([
    ["Total estimated refund", "", "Grand subtotal €40.00\nImport fees deposit: €5.90\nTotal estimated refund: €45.90"],
    ["退款写在合计前面", "", "Your refund\nTotal: €45.90"],
    ["标题说退款", "Your refund for ‘DEMO cup’", "Order Total: €45.90"],
    ["标题说取消", "已取消：“DEMO 杯子”", "总价\n1234 JPY"],
    ["日文", "返金のお知らせ", "合計: ¥1,234"],
    ["中文预计退款", "", "小计 €40.00\n预计退款总额：€45.90\n合计 €45.90"],
    ["德语", "Ihre Rückerstattung", "Gesamtsumme: 45,90 €"],
  ])("%s：不给金额，也不给线索", (_, subject, body) => {
    expect(read(body, subject)).toMatchObject({ paid: null, maybe: [] });
    expect(extractMail({ subject, from: "return@amazon.de", bodyText: `Order # ${A}\n${body}` }).amount).toBeUndefined();
  });

  it("商品名里带 cancelling、return 不算退货；页脚说可以退款也不算", () => {
    expect(read("Order Total: £20.00\n\nSee our refund policy.", "Ordered: ‘DEMO Noise Cancelled Headphones, Return Edition’").paid).toEqual({ amount: 20, currency: "GBP" });
    expect(read("总价\n1234 JPY", "已订购：“DEMO Refund 玩具”").paid).toEqual(jpy(1234));
  });
});

describe("标题顺口提到退货、取消的，还是正常的信", () => {
  const usd = { amount: 30, currency: "USD" };
  it.each([
    "Order confirmed | Free returns", "Your Amazon.com order is confirmed | Free returns", "Order confirmation (easy returns & exchanges)", "Order #10023 confirmed. Returns accepted until Jan 31",
    "Order received. Cancellation possible until dispatch", "Your order has shipped and can no longer be cancelled",
    "ご注文の確認（返品・交換について）", "【返品無料】ご注文ありがとうございます", "ご注文確認（キャンセル不可）",
    "订单确认（7天无理由退货）", "订单已支付，支持极速退款", "下单成功（取消请联系客服）",
    "Bestellbestätigung – 30 Tage Rückgaberecht", "Ihre Bestellung 10023 ist bestätigt – Rückgabe bis 31. Januar möglich", "Ihre Amazon.de Bestellung wurde versandt – kostenlose Rücksendung",
  ])("%s：读得到实付", (subject) => {
    expect(read("Order Total: $30.00", subject).paid).toEqual(usd);
  });
  it.each([
    "Your refund for order 10023", "Return received – order confirmed as returned", "Delivered: Your return", "Your replacement order is confirmed", "Refund notice | Order #10023",
    "Payment failed – order cancelled", "Cancellation of your order – no payment was taken", "Your request to cancel your order", "Successfully cancelled: ‘DEMO cup’",
    "返金手続き完了のお知らせ", "ご注文のキャンセルについて", "返品のご注文の確認", "交換商品を発送しました",
    "订单已送达，退款已到账", "您的退换货申请已通过", "订单已取消", "取消申请已提交",
    "Ihre Rückerstattung", "Storniert: „DEMO Becher“", "Stornierung Ihrer Bestellung", "Stornierung beantragt", "Ihre Stornierung wurde abgelehnt", "Zahlung erforderlich, sonst Stornierung Ihrer Bestellung", "Gutschrift zu Ihrer Bestellung",
  ])("%s：退货、退款、取消的，不读", (subject) => {
    expect(read("Order Total: $30.00", subject)).toMatchObject({ paid: null, maybe: [] });
  });
});

describe("一封信里几个订单", () => {
  const each = (body: string) => Object.fromEntries([...readMailMoney({ body })].map(([no, r]) => [no, r.paid?.amount ?? null]));
  it("各有合计的分开取；合计写在单号前面也行", () => {
    expect(each(`订单编号 ${A}\n总价\n1000 JPY\n订单编号 ${B}\n总价\n2500 JPY`)).toEqual({ [A]: 1000, [B]: 2500 });
    expect(each(`总价 1000 JPY\n订单编号 ${A}\n总价 2500 JPY\n订单编号 ${B}`)).toEqual({ [A]: 1000, [B]: 2500 });
    expect(each(`您的订单：${A}、${B}\n\n${A}\n总价 1000 JPY\n${B}\n总价 2500 JPY`)).toEqual({ [A]: 1000, [B]: 2500 });
  });
  it("最后的全部合计不算给最后一单", () => {
    expect(each(`${A}\n总价 1000 JPY\n${B}\n总价 2500 JPY\n${C}\n总价 500 JPY\n总价 4000 JPY`)).toEqual({ [A]: 1000, [B]: 2500, [C]: 500 });
    expect(each(`${A}\nOrder Total: $10.00\n${B}\nOrder Total: $20.00\nGrand Total: $30.00`)).toEqual({ [A]: 10, [B]: 20 });
  });
  it("只有一个总数、有一单没写、前后两种读法不一样：都不给", () => {
    expect(each(`${A}\n${B}\n总价 3500 JPY`)).toEqual({ [A]: null, [B]: null });
    expect(each(`${A}\n总价 1000 JPY\n${B}\n${C}\n总价 500 JPY`)).toEqual({ [A]: null, [B]: null, [C]: null });
    expect(each(`${A}、${B}\n总价 1000 JPY\n${A}\n总价 2500 JPY\n${B}`)).toEqual({ [A]: null, [B]: null });
  });
  it("网址里的单号不算另一单", () => {
    expect(each(`${A}\n总价 1000 JPY\nhttps://www.amazon.co.jp/your-orders?orderID=${B}`)).toEqual({ [A]: 1000 });
  });
  it("识别结果用的是那一单自己的", () => {
    expect(extractMail({ subject: "已订购", from: "auto-confirm@amazon.co.jp", bodyText: `订单编号 ${A}\n总价\n1000 JPY\n订单编号 ${B}\n总价\n2500 JPY` })).toMatchObject({ orderNo: A, amount: 1000 });
  });
});

describe("别家的信", () => {
  it("随便出现的币种和数字不当金额；转运商写的费用不当货款", () => {
    expect(extractMail({ subject: "Order Confirmation", from: "shop@demo.example", bodyText: "订单号: 900000012345678\nImport fees deposit: EUR 5.90" }).amount).toBeUndefined();
    expect(extractMail({ subject: "Order Confirmation", from: "shop@demo.example", bodyText: "订单号: 900000012345678\nTotal: EUR 1,205.90" }).amount).toBe(1205.9);
    expect(extractMail({ subject: "转运货件已打包待出库", from: "notify@buyandship.example", bodyText: "运单号 TBA9001002001\n合计: CNY 85" }).amount).toBeUndefined();
  });
});

describe("是不是订单确认信", () => {
  it.each([
    ["已订购：“DEMO 已发货贴纸”", true],
    ["Ihre Amazon.de Bestellung von DEMO Tasse", true],
    ["Ihre Bestellung bei Amazon.de", true],
    ["Ihre Bestellung wurde versandt", false],
    ["Your Amazon.co.uk order of DEMO cup has been dispatched", false],
    ["Your Amazon.co.uk order of DEMO cup", true],
    ["Ordered: ‘DEMO shipped-in-box puzzle’", true],
    ["您的订单确认已取消", false],
  ])("%s → %s", (subject, want) => expect(isOrderConfirmation(subject)).toBe(want));
});
