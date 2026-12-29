/** 正文里的「商品」「item」：写成标签的才是商品名，一句话中间的不是。单号、商品、句子全是编的。 */
import { describe, expect, it } from "vitest";
import { extractMail } from "../../src/domain/extract.ts";
import { subjectFrame } from "../../shared/domain/mailSubject.ts";
import { parsePasteHeuristic } from "../../src/lib/pasteParse.ts";

const name = (body: string, from = "order-update@amazon.com") => extractMail({ subject: "DEMO", from, bodyText: `Amazon.com\nOrder #112-9600001-1000001\n${body}\n` }).itemName;

describe("半句话不当商品名", () => {
  it.each([
    ["英文", "Once we receive the item(s) below, we'll issue your refund."],
    ["英文", "Once we receive the item below, we'll issue your refund."],
    ["英文", "You can return items within 30 days of receipt."],
    ["英文", "Return or replace any item in Your Orders."],
    ["英文", "The items listed below will arrive separately."],
    ["英文", "If an item arrives damaged, contact us."],
    ["英文", "Item delivered on Dec 3."],
    ["英文", "Items below ship from DEMO Shop."],
    ["英文", "Reason for returning this item: No longer needed"],
    ["英文", "Item Subtotal: $24.90"],
    ["英文", "Items: 2"],
    ["英文", "Item(s): $24.90"],
    ["日文", "以下の商品を受け取り次第、返金いたします。"],
    ["日文", "商品を受け取り次第、返金いたします。"],
    ["日文", "商品の到着後30日以内であれば返品できます。"],
    ["日文", "ご注文の商品は12月9日にお届け予定です。"],
    ["日文", "商品合計： ￥1,980"],
    ["日文", "商品の小計： ￥1,980"],
    ["日文", "商品番号：B000000000"],
    ["中文", "收到以下商品后，我们会为您退款。"],
    ["中文", "商品签收后 30 天内可以退货。"],
    ["中文", "您可以在 30 天内退回商品，运费由我们承担。"],
    ["中文", "以下商品 将分开发货。"],
    ["中文", "商品总额：1,980 日元"],
    ["中文", "商品编号：12345"],
    ["中文", "商品 数量 价格"],
    ["中文", "为您推荐的商品\nDEMO 广告"],
    ["中文", "查看更多商品\nDEMO 广告"],
    ["日文", "おすすめ商品\nDEMO 広告"],
    ["中文", "商品\n运单号: JD9600000001"],
    ["中文", "和另外 1 件商品\nDEMO"],
    ["英文", "and 2 more items\nDEMO"],
    ["英文", "Once we receive the\nitem\nbelow, we'll issue your refund."],
    ["英文", "Your item\nwill arrive tomorrow"],
    ["英文", "item delivered to the front door"],
    ["德文", "Sobald wir die unten aufgeführten Artikel erhalten, erstatten wir Ihnen den Betrag."],
    ["德文", "Sie können Artikel innerhalb von 30 Tagen zurückgeben."],
  ])("%s：%s", (_lang, line) => {
    expect(name(line)).toBeUndefined();
    // 别家的信、粘贴进来的文字走的是另一条路
    expect(name(line, "news@shop.example.com")).toBeUndefined();
    expect(parsePasteHeuristic(`订单号: 250-9600001-1000001\n${line}`).candidates[0]?.itemName).toBeUndefined();
  });

  it("句子比商品名长，也不会把真的商品名挤掉", () => {
    expect(name("* DEMO 杯\n数量: 1\n1,980 JPY\n\n收到以下商品后，我们会为您退款，退款会原路退回您的付款方式。")).toBe("DEMO 杯");
    expect(name("* DEMO Cup\nQuantity: 1\n$24.90\n\nIf an item arrives damaged you can return it within 30 days for a full refund")).toBe("DEMO Cup");
  });
});

describe("真的标签照旧认", () => {
  it.each([
    ["Item: DEMO Cup", "DEMO Cup"],
    ["item: DEMO Cup", "DEMO Cup"],
    ["Item(s): DEMO Cup", "DEMO Cup"],
    ["Items: DEMO Cup", "DEMO Cup"],
    ["Item name: DEMO Cup", "DEMO Cup"],
    ["Returned item: DEMO Cup", "DEMO Cup"],
    ["Item\nDEMO Cup\nQuantity: 1", "DEMO Cup"],
    ["Item DEMO Cup", "DEMO Cup"],
    ["商品：DEMO 保温杯", "DEMO 保温杯"],
    ["商品: 不锈钢保温杯 480ml", "不锈钢保温杯 480ml"],
    ["退货商品：DEMO 保温杯", "DEMO 保温杯"],
    ["商品名称：DEMO 保温杯", "DEMO 保温杯"],
    ["商品 DEMO 保温杯", "DEMO 保温杯"],
    ["商品名：DEMO カップ", "DEMO カップ"],
    ["品名：DEMO カップ", "DEMO カップ"],
    ["【商品】DEMO カップ", "DEMO カップ"],
    ["■商品\nDEMO カップ\n数量：1", "DEMO カップ"],
    ["ご注文商品\n━━━━\nDEMO カップ\n数量：1", "DEMO カップ"],
    ["发货商品\nDEMO 保温杯\n数量: 1", "DEMO 保温杯"],
    ["Item Description: DEMO Cup", "DEMO Cup"],
    ["Item\neufy DEMO Vacuum\nQuantity: 1", "eufy DEMO Vacuum"],
    ["Item:\neufy DEMO Vacuum\nQuantity: 1", "eufy DEMO Vacuum"],
    ["商品名\niPhone 手机壳 DEMO", "iPhone 手机壳 DEMO"],
    ["商品信息：DEMO 保温杯", "DEMO 保温杯"],
    ["商品 | DEMO 保温杯", "DEMO 保温杯"],
    ["商品 iPhone 手机壳 DEMO", "iPhone 手机壳 DEMO"],
    ["您的商品“DEMO 保温杯”已发货", "DEMO 保温杯"],
    ["ご注文の商品「DEMO カップ」を発送しました", "DEMO カップ"],
  ])("%s", (line, want) => {
    expect(name(line)).toBe(want);
    expect(parsePasteHeuristic(`订单号: 250-9600001-1000001\n${line}`).candidates[0]?.itemName).toBe(want);
  });
});

describe("标题写「Ordered 1 item: 商品名」", () => {
  const subject = (s: string) => extractMail({ subject: s, from: "auto-confirm@amazon.com", bodyText: "Amazon.com\nOrder #112-9600001-1000001\n" }).itemName;
  it("件数不带进名字里；名字里的 Return 不当成退货信", () => {
    expect(subject("Ordered 1 item: DEMO Cards")).toBe("DEMO Cards");
    expect(subject("Shipped 2 items: DEMO Cup 480ml")).toBe("DEMO Cup 480ml");
    expect(subject("Ordered: DEMO Cup 480ml")).toBe("DEMO Cup 480ml");
    expect(subjectFrame("Ordered 1 item: DEMO Return Label Refund Kit")).toBe("Ordered");
  });
  it("只写了几件、没写名字的，没有名字", () => {
    expect(subject("Ordered 3 items")).toBeUndefined();
  });
});
