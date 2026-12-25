/** 粘贴认金额。页面文字都是按公开常见的写法编的，没有真订单。 */
import { describe, expect, it } from "vitest";
import { applyPaste, defaultCurrency, readAmount, readOrderDays, readOrderPaste } from "../../shared/domain/orderPaste.ts";

const JP = "250-1111111-1111111", JP2 = "250-2222222-2222222", DE = "302-3333333-3333333", UK = "202-4444444-4444444", US = "111-5555555-5555555", US2 = "111-6666666-6666666";
const read = (t: string) => Object.fromEntries(readOrderPaste(t).map((o) => [o.orderNo, o.amounts.map((a) => `${a.amount} ${a.currency}`)]));

describe("四站「我的订单」列表", () => {
  it("日文、中文界面：合计写在单号前面；全角符号也认", () => {
    expect(read(`注文日\n2026年12月1日\n合計\n￥12,345\nお届け先\nデモ\n注文番号 ${JP}\n注文内容を表示 領収書等\n配達済み\nDEMO カップ\n再度購入\n注文日\n2026年11月20日\n合計\n￥980\n注文番号 ${JP2}\nDEMO`)).toEqual({ [JP]: ["12345 JPY"], [JP2]: ["980 JPY"] });
    expect(read(`下单日期\n2026年12月1日\n总计\n￥１２,３４５\n收货人\n演示\n订单编号 ${JP}\n查看订单详情`)).toEqual({ [JP]: ["12345 JPY"] });
    expect(read(`下單日期\t總計\n2026年12月1日\n總計 JP¥3,000\n訂單編號 ${JP}`)).toEqual({ [JP]: ["3000 JPY"] });
  });
  it("德文：1.234,56 €，不换行空格", () => {
    expect(read(`Bestellung aufgegeben\n1. Dezember 2026\nSumme\n1.234,56\u00a0€\nVersand an\nDemo\nBestellnr. ${DE}\nBestelldetails anzeigen`)).toEqual({ [DE]: ["1234.56 EUR"] });
  });
  it("英文：英镑、美元；带方向符号的单号；挤在一行也认", () => {
    expect(read(`Order placed\n1 December 2026\nTotal\n£12.34\nDispatch to\nDemo\nOrder # \u200e${UK}\u200e`)).toEqual({ [UK]: ["12.34 GBP"] });
    expect(read(`Order placed December 1, 2026 Total $1,045.60 Ship to Demo Order # ${US} View order details Order placed November 2, 2026 Total $7.00 Ship to Demo Order # ${US2}`)).toEqual({ [US]: ["1045.60 USD"], [US2]: ["7 USD"] });
  });
  it("没复制到下单日期：按合计在单号前面还是后面对", () => {
    expect(read(`Total\n$10.00\nOrder # ${US}\nDEMO\nTotal\n$20.00\nOrder # ${US2}`)).toEqual({ [US]: ["10 USD"], [US2]: ["20 USD"] });
    expect(read(`Order # ${US}\nOrder Total: $10.00\nOrder # ${US2}\nOrder Total: $20.00`)).toEqual({ [US]: ["10 USD"], [US2]: ["20 USD"] });
  });
  it("数字订单（D01-）自成一单，金额不会算到旁边那单", () => {
    expect(read(`Order placed\nDec 2, 2026\nTotal\n$9.99\nOrder # D01-7777777-7777777\nOrder placed\nDec 1, 2026\nOrder # ${US}\nCancelled`)).toEqual({ "D01-7777777-7777777": ["9.99 USD"], [US]: [] });
  });
  it("没有单号的卡片不借给别人", () => {
    expect(read(`Order placed\nDec 2, 2026\nOrder # ${US}\nCancelled\n${"DEMO item text ".repeat(15)}\nOrder placed\nDec 1, 2026\nTotal\n$88.00`)).toEqual({ [US]: [] });
  });
});

describe("订单详情页", () => {
  it("小计、税前、退款、预授权、单价都不当合计；请款额优先", () => {
    expect(read(`Ordered on December 1, 2026 Order# ${US}\nOrder Summary\nItem(s) Subtotal: $40.00\nShipping & Handling: $5.00\nTotal before tax: $45.00\nEstimated tax: $3.00\nTotal: $48.00\nGrand Total: $46.50\nRefund Total: $5.00\nDEMO cup $20.00`)).toEqual({ [US]: ["46.50 USD"] });
    expect(read(`注文日 2026年12月1日 注文番号 ${JP}\n商品の小計: ￥5,000\n配送料・手数料: ￥400\n注文合計: ￥5,400\nAmazonポイント: -￥200\nご請求額: ￥5,200\n返金合計 ￥1,000`)).toEqual({ [JP]: ["5200 JPY"] });
    expect(read(`Bestellt am 1. Dezember 2026 Bestellnr. ${DE}\nZwischensumme: 40,00 €\nSumme: 45,00 €\nGesamtsumme: 45,00 €\nErstattung\nSumme: 9,00 €`)).toEqual({ [DE]: ["45 EUR"] });
  });
  it("只有退款或预授权：不填", () => {
    expect(read(`下单日期 2026年12月1日 订单编号 ${JP}\n退款\n合计 ￥1,000\n预授权 总额 ￥2,000`)).toEqual({ [JP]: [] });
    expect(read(`Order placed Dec 1 Order # ${US}\nRefund issued\nTotal\n$5.00`)).toEqual({ [US]: [] });
  });
  it("打印页：单号在下单日期前面", () => {
    expect(read(`Final Details for Order #${US}\nOrder Placed: December 1, 2026\nOrder Total: $45.67`)).toEqual({ [US]: ["45.67 USD"] });
  });
});

describe("打印页连着贴几张：单号写在下单日期前面，各归各的", () => {
  const print = (no: string, day: string, total: string) => `Final Details for Order #${no}\nOrder Placed: ${day}\nAmazon.com order number: ${no}\nOrder Total: $${total}\nDEMO item`;
  it("英文、日文、德文", () => {
    const en = `${print(US, "December 1, 2026", "10.00")}\n${print(US2, "November 1, 2026", "20.00")}`;
    expect(read(en)).toEqual({ [US]: ["10 USD"], [US2]: ["20 USD"] });
    expect(readOrderDays(en)).toEqual([{ orderNo: US, day: "2026-12-01" }, { orderNo: US2, day: "2026-11-01" }]);
    const jp = `注文番号 ${JP} の領収書\n注文日: 2026年12月1日\n注文合計: ￥1,000\n注文番号 ${JP2} の領収書\n注文日: 2026年11月1日\n注文合計: ￥2,000`;
    expect(read(jp)).toEqual({ [JP]: ["1000 JPY"], [JP2]: ["2000 JPY"] });
    expect(read(`Bestellnr. ${DE}\nBestellung aufgegeben am 1. Dezember 2026\nGesamtsumme: 9,00 €\nBestellnr. 302-9999999-9999999\nBestellung aufgegeben am 2. Dezember 2026\nGesamtsumme: 8,00 €`)).toEqual({ [DE]: ["9 EUR"], "302-9999999-9999999": ["8 EUR"] });
  });
  it("列表页从半张卡开始复制，还是按列表页认", () => {
    const list = `Order # ${US}\nView order details\nDEMO\nOrder placed\nNovember 1, 2026\nTotal\n$20.00\nOrder # ${US2}\nView order details`;
    expect(read(list)).toEqual({ [US]: [], [US2]: ["20 USD"] });
    expect(readOrderDays(list)).toEqual([{ orderNo: US2, day: "2026-11-01" }]);
  });
  it("最后一张只复制到合计：不借给前面那单", () => {
    expect(read(`Order placed\nDecember 1, 2026\nOrder # ${US}\nCancelled\nView order details\nOrder placed\nNovember 1, 2026\nTotal\n$20.00`)).toEqual({ [US]: [] });
  });
});

it("同一单号金额不一样：都给出来；一样的只算一个", () => {
  const card = (n: string) => `注文日 2026年12月1日\n合計 ￥${n}\n注文番号 ${JP}\n`;
  expect(read(card("5,000") + card("4,800"))).toEqual({ [JP]: ["5000 JPY", "4800 JPY"] });
  expect(read(card("5,000") + card("5,000"))).toEqual({ [JP]: ["5000 JPY"] });
});

describe("下单日期", () => {
  const days = (t: string) => Object.fromEntries(readOrderDays(t).map((o) => [o.orderNo, o.day]));
  it("四站的写法都认，各归各的单", () => {
    expect(days(`注文日\n2026年12月1日\n合計\n￥12,345\n注文番号 ${JP}\nDEMO\n注文日\n2026年11月20日\n合計\n￥980\n注文番号 ${JP2}`)).toEqual({ [JP]: "2026-12-01", [JP2]: "2026-11-20" });
    expect(days(`下单日期：2026年12月1日\n总计\n￥980\n订单编号 ${JP}`)).toEqual({ [JP]: "2026-12-01" });
    expect(days(`Bestellung aufgegeben\n1. März 2026\nSumme\n9,00 €\nBestellnr. ${DE}`)).toEqual({ [DE]: "2026-03-01" });
    expect(days(`Order placed\n1 December 2026\nTotal\n£12.34\nOrder # ${UK}\nOrder placed November 2, 2026 Total $7.00 Order # ${US}`)).toEqual({ [UK]: "2026-12-01", [US]: "2026-11-02" });
    expect(days(`Final Details for Order #${US}\nOrder Placed: December 1, 2026\nOrder Total: $45.67`)).toEqual({ [US]: "2026-12-01" });
  });
  it("没写年份、日子不存在、不是紧跟着的、一张卡里几个单号的，都不要", () => {
    expect(days(`Order placed\nDec 1\nOrder # ${US}`)).toEqual({});
    expect(days(`注文日 2026年2月30日 注文番号 ${JP}`)).toEqual({});
    expect(days(`注文日 不明\n配達 2026年12月5日\n注文番号 ${JP}`)).toEqual({});
    expect(days(`注文日 2026年12月1日 注文番号 ${JP} 注文番号 ${JP2}`)).toEqual({});
    expect(days(`2026年12月1日 注文番号 ${JP}`)).toEqual({});
  });
  it("退货、换货、上次购买的日期不是下单日", () => {
    for (const t of ["Return placed on", "Replacement ordered on", "Last ordered on", "Exchange placed on"]) expect(days(`Order # ${US}\n${t} December 20, 2026`)).toEqual({});
    expect(days(`Zuletzt bestellt am 20. Dezember 2026 Bestellnr. ${DE}`)).toEqual({});
    expect(days(`前回の注文日 2026年12月20日 注文番号 ${JP}`)).toEqual({});
  });
  it("同一单写了两个日期：说不准，不要；写了两遍一样的照认", () => {
    expect(days(`注文日 2026年12月1日 注文番号 ${JP}\n注文日 2026年12月2日 注文番号 ${JP}`)).toEqual({});
    expect(days(`注文日 2026年12月1日 注文番号 ${JP}\n注文日 2026年12月1日 注文番号 ${JP}`)).toEqual({ [JP]: "2026-12-01" });
  });
});

it("和订单无关的文字、很长的文字", () => {
  expect(readOrderPaste("DEMO 随便写的 合计 ￥5,000")).toEqual([]);
  const long = Array.from({ length: 400 }, (_, i) => `Order placed\nDec 1, 2026\nTotal\n$${i + 1}.00\nOrder # 111-0000000-${String(i).padStart(7, "0")}\n${"DEMO text ".repeat(60)}`).join("\n");
  const t = performance.now();
  expect(readOrderPaste(long)).toHaveLength(400);
  expect(performance.now() - t).toBeLessThan(3000);
});

it("金额写法", () => {
  const ok: [string, string, string][] = [["12,345", "JPY", "12345"], ["￥12,345", "JPY", "12345"], ["1.234,56", "EUR", "1234.56"], ["1.234", "EUR", "1234"], ["49,9", "EUR", "49.90"], ["1,234.5", "USD", "1234.50"], ["12.34€", "EUR", "12.34"], ["0.5", "GBP", "0.50"], ["12.00", "USD", "12"]];
  for (const [raw, cur, want] of ok) expect(readAmount(raw, cur), raw).toBe(want);
  for (const [raw, cur] of [["12.5", "JPY"], ["1.234", "USD"], ["0", "JPY"], ["", "JPY"], ["-5", "USD"], ["1,23,456", "USD"], ["1,234,56", "EUR"], ["abc", "USD"]] as const) expect(readAmount(raw, cur), raw).toBeNull();
  expect([defaultCurrency("Amazon.de", null), defaultCurrency("日亚", "CNY"), defaultCurrency("DEMO 店", "USD"), defaultCurrency("DEMO 店", null)]).toEqual(["EUR", "JPY", "USD", "CNY"]);
});

describe("填进输入框", () => {
  const row = (orderId: string, orderNo: string | null) => ({ orderId, orderNo, currency: "JPY" });
  const yen = (...n: string[]) => n.map((amount) => ({ amount, currency: "JPY" }));
  it("填空的；手填的不盖，不一样就给选；对不上的数出来", () => {
    const r = applyPaste([row("a", JP), row("b", JP2), row("c", null), row("d", US)], { b: { amount: "900", currency: "JPY" } }, [
      { orderNo: JP, amounts: yen("100") }, { orderNo: JP2, amounts: yen("980") }, { orderNo: UK, amounts: yen("1") }, { orderNo: US, amounts: [] },
    ]);
    expect(r.summary).toEqual({ filled: 1, choose: 1, noAmount: 1, unknown: 1 });
    expect(r.drafts.a).toMatchObject({ amount: "100", pasted: true });
    expect(r.drafts.b).toMatchObject({ amount: "900", options: yen("980") });
  });
  it("分几次粘贴，第二次金额不一样：收回自动填的，让用户选", () => {
    const one = applyPaste([row("a", JP)], {}, [{ orderNo: JP, amounts: yen("100") }]);
    const two = applyPaste([row("a", JP)], one.drafts, [{ orderNo: JP, amounts: yen("90") }]);
    expect(two.drafts.a).toEqual({ amount: "", currency: "JPY", options: yen("100", "90") });
    expect(two.summary.choose).toBe(1);
    const picked = applyPaste([row("a", JP)], { a: { ...two.drafts.a!, amount: "90" } }, [{ orderNo: JP, amounts: yen("90") }]);
    expect(picked.summary).toMatchObject({ filled: 1, choose: 0 });
    expect(picked.drafts.a!.amount).toBe("90");
  });
  it("表里两单同一个单号：不自动填，免得算两遍", () => {
    const r = applyPaste([row("a", JP), row("b", JP)], {}, [{ orderNo: JP, amounts: yen("100") }]);
    expect(r.summary.choose).toBe(2);
    expect(r.drafts.a!.amount).toBe("");
  });
});
