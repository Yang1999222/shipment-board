/** 邮件里的商品、件数、标价（全是编的数据）。 */
import { describe, expect, it } from "vitest";
import { findQuantity, readMailLines, sameItem } from "../../shared/domain/mailItems.ts";
import { extractMail } from "../../src/domain/extract.ts";

const ORDER = `谢谢您的订购

订单编号
250-0000001-0000001

查看或编辑订单
https://www.amazon.co.jp/your-orders/x7demo?ref=x7

* DEMO 保温杯 480ml 不锈钢 真空
  隔热 大口径
  数量: 1
  3,980 JPY

* DEMO 旅行枕 充气 便携
  数量: 3
  1200 JPY

总价
8,300 JPY
`;

describe("逐件读邮件里的商品", () => {
  it("名字折行接起来，数量和标价各归各", () => {
    expect(readMailLines(ORDER)).toEqual([
      { name: "DEMO 保温杯 480ml 不锈钢 真空 隔热 大口径", quantity: 1, unitPrice: 3980, currency: "JPY" },
      { name: "DEMO 旅行枕 充气 便携", quantity: 3, unitPrice: 1200, currency: "JPY" },
    ]);
  });
  it("金额写的是几件一共多少时，折成单价", () => {
    expect(readMailLines("* DEMO Tasse\n  Menge: 2\n  30,00 €\n\nSumme\n34,90 €")).toEqual([{ name: "DEMO Tasse", quantity: 2, unitPrice: 15, currency: "EUR" }]);
  });
  it("没有数量的列表（广告、推荐）不算商品；没写价格就空着", () => {
    expect(readMailLines("* 推荐商品 A\n* 推荐商品 B\nhttps://example.com\n数量: 2")).toEqual([]);
    expect(readMailLines("* DEMO Lamp\n  Quantity: 1\n  Track package")).toEqual([{ name: "DEMO Lamp", quantity: 1 }]);
  });
  it("整封识别：总价读得到，网址里的 x7 不当件数", () => {
    const e = extractMail({ subject: "已订购：DEMO 保温杯", from: "auto-confirm@amazon.co.jp", bodyText: ORDER });
    expect(e).toMatchObject({ orderNo: "250-0000001-0000001", amount: 8300, currency: "JPY", quantity: 1 });
    expect(e.items).toHaveLength(2);
  });
  it("一封里有几个订单时不逐件列，分不清哪件是哪单的", () => {
    expect(extractMail({ subject: "已订购", from: "auto-confirm@amazon.co.jp", bodyText: `${ORDER}\n250-0000002-0000002` }).items).toBeUndefined();
  });
});

describe("件数", () => {
  it.each([["数量：2", 2], ["Quantity: 3", 3], ["DEMO 杯子 ×2", 2], ["DEMO cup x 4\n", 4], ["https://a.example/x7abc", undefined], ["it&#x27;s", undefined], ["DEMO 收纳盒 30×40cm", undefined], ["Model X100", undefined], ["数量: 0", undefined], ["没写", undefined]])("%s → %s", (text, n) => {
    expect(findQuantity(text)).toBe(n);
  });
  it.each([
    "https://www.amazon.co.jp/gp/css/x7/order?ref=x7&quantity:7",
    "http://demo.example/qty7/Menge:7",
    "www.demo.example/item x7abc",
    "https://demo.example/a?x=1&qty=7 查看订单",
    "<https://demo.example/r/×7>",
    "https://demo.example/数量:7",
  ])("网址里的数字不是件数：%s", (url) => {
    expect(findQuantity(url)).toBeUndefined();
    expect(findQuantity(`${url}\n数量: 2`)).toBe(2);
    expect(extractMail({ subject: "已发货：“DEMO 杯子”", from: "shipment-tracking@amazon.co.jp", bodyText: `订单编号 250-0000001-0000001\n${url}\n* DEMO 杯子\n${url}\n总价\n1234 JPY` }).quantity).toBeUndefined();
  });
  it("名字、数量、价格挤在一行也读得出", () => {
    expect(readMailLines("* DEMO 保温杯 480ml 数量: 1 1234 JPY 总价 1234 JPY")).toEqual([{ name: "DEMO 保温杯 480ml", quantity: 1, unitPrice: 1234, currency: "JPY" }]);
    expect(readMailLines("* DEMO 保温杯\n数量: 2 1,234 JPY\n总价 2,468 JPY")).toEqual([{ name: "DEMO 保温杯", quantity: 2, unitPrice: 1234, currency: "JPY" }]);
  });
  it("标题被截断也认得出是同一件，款式不同算两件", () => {
    expect(sameItem("DEMO 保温杯 480ml 不锈", "DEMO 保温杯 480ml 不锈钢 大口径")).toBe(true);
    expect(sameItem("DEMO 手环 M 黑色", "DEMO 手环 M 白色")).toBe(false);
  });
});
