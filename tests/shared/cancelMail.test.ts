/** 取消信只看标题认。标题、商品名全是编的。 */
import { expect, it } from "vitest";
import { cancelSubject, isCancelMail } from "../../shared/domain/mailItems.ts";
import { classifyMail } from "../../src/domain/classify.ts";
import { extractMail } from "../../src/domain/extract.ts";

it.each([
  "已取消：“DEMO 退货收纳盒”", "您的订单已取消", "您的订单已取消并退款", "ご注文のキャンセルを承りました", "ご注文がキャンセルされました",
  "Your Amazon.com order has been canceled", "Successful cancellation of your order", "Item canceled: DEMO Return Labels", "Ihre Bestellung wurde storniert", "Stornierung Ihrer Bestellung",
])("是取消信：%s", (s) => expect(isCancelMail(s)).toBe(true));

it.each([
  "已发货：“DEMO 已取消贴纸”", "取消申请已收到", "订单取消失败", "无法取消您的订单", "您的退货已取消", "取件已取消", "キャンセルリクエストを受け付けました", "キャンセルできませんでした",
  "Your order could not be canceled", "Your order will be cancelled soon", "Your return has been cancelled", "Your subscription has been cancelled", "Ihre Bestellung wurde nicht storniert", "Ordered: ‘DEMO Noise Cancelling Headphones’",
])("不是取消信：%s", (s) => expect(isCancelMail(s)).toBe(false));

it("写了哪样、是不是只有一部分", () => {
  expect(cancelSubject("已取消：“DEMO 杯子”")).toEqual({ name: "DEMO 杯子", partly: false });
  expect(cancelSubject("Item canceled: DEMO Travel Mug")).toEqual({ name: "DEMO Travel Mug", partly: false });
  expect(cancelSubject("已取消：“DEMO 杯子” 和另外 2 件商品").partly).toBe(true);
  expect(cancelSubject("您订单中的部分商品已取消")).toEqual({ partly: true });
  expect(cancelSubject("您的订单已取消")).toEqual({ partly: false });
});

const read = (subject: string, bodyText: string) => extractMail({ subject, from: "auto-confirm@amazon.co.jp", bodyText: `Amazon.co.jp\n订单编号 250-9600009-1000009\n${bodyText}` });
it("状态不看正文里顺带说的话；取消信里的半句话不当商品名", () => {
  expect(read("ご注文の確認", "発送予定日: 12月9日。発送前ならキャンセルできます。").statusHint).toBe("待发货");
  expect(read("发货通知", "已发货。已取消的商品不会扣款。").statusHint).toBe("运输中");
  expect(read("Your refund has been issued", "Item delivered on Dec 3.").statusHint).toBeUndefined();
  expect(read("ご注文のキャンセル", "商品の発送前のため請求されません。")).toMatchObject({ statusHint: "已取消", itemName: undefined, items: undefined });
  expect(read("已取消：“DEMO 杯子” 和另外 2 件商品", "").statusHint).toBeUndefined();
  expect(read("您的订单已取消", "* DEMO 杯子\n* DEMO 台灯\n").items?.map((i) => i.name)).toEqual(["DEMO 杯子", "DEMO 台灯"]);
});

it("德文取消信算订单邮件；和订单无关的取消通知不算", () => {
  expect(classifyMail({ subject: "Ihre Bestellung wurde storniert", bodyText: "Bestellnummer 250-9600009-1000009" })).toBe("order");
  expect(classifyMail({ subject: "Canceled event: DEMO weekly sync", bodyText: "The meeting is off." })).toBe("non_logistics");
});
