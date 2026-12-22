import { describe, expect, it } from "vitest";
import {
  detectAmazonSite,
  siteFromHosts,
  siteFromOrderNo,
  siteFromPlatform,
} from "../../shared/domain/amazonSite.ts";
import { findTotalAmount, parseMoneyNumber } from "../../shared/domain/money.ts";
import { extractMail } from "../../src/domain/extract.ts";
import { decideMatch } from "../../src/domain/match.ts";

describe("亚马逊四站识别", () => {
  it("依次看发件人域名、链接域名、订单号、币种", () => {
    expect(detectAmazonSite({ from: '"Amazon.de" <versand@amazon.de>', text: "Total EUR 1" })).toMatchObject({ site: "de", source: "mail_domain" });
    expect(detectAmazonSite({ linkHosts: "www.amazon.co.uk www.amazon.co.uk", text: "" })).toMatchObject({ site: "uk", source: "link_domain" });
    expect(detectAmazonSite({ text: "Order #304-1111111-2222222" })).toMatchObject({ site: "de", source: "order_no" });
    expect(detectAmazonSite({ text: "Your Amazon order total £12.00" })).toMatchObject({ site: "uk", source: "currency" });
  });

  it("判断不了返回 null，不默认美亚", () => {
    expect(detectAmazonSite({ text: "Your Amazon parcel is on the way." })).toBeNull();
    expect(siteFromOrderNo("701-1111111-2222222")).toBeNull();
    expect(siteFromHosts("amazon.com.au amazon.dev")).toBeNull();
  });

  it("显示名里的域名不算发件域名", () => {
    expect(detectAmazonSite({ from: '"amazon.com" <noreply@example.com>', text: "hello" })).toBeNull();
  });

  it("手填的中文写法也能归到站点，平台名本身不改写", () => {
    expect(siteFromPlatform("日本亚马逊")).toBe("jp");
    expect(siteFromPlatform("德亚")).toBe("de");
    expect(siteFromPlatform("amazon.co.uk")).toBe("uk");
    expect(siteFromPlatform("iHerb")).toBeNull();
  });
});

describe("合计金额", () => {
  it("认欧洲和英美两种写法", () => {
    expect(parseMoneyNumber("1.299,00")).toBe(1299);
    expect(parseMoneyNumber("1,299.50")).toBe(1299.5);
    expect(parseMoneyNumber("49,99")).toBe(49.99);
    expect(parseMoneyNumber("8,909")).toBe(8909);
    expect(findTotalAmount("Order Total: 189,99 €")).toEqual({ amount: 189.99, currency: "EUR" });
    expect(findTotalAmount("Subtotal: £40.00\nOrder Total: £49.00")).toEqual({ amount: 49, currency: "GBP" });
  });

  it("没有币种标记不认", () => {
    expect(findTotalAmount("Total 3 items")).toBeNull();
  });
});

describe("德亚 / 英亚邮件", () => {
  it("德亚英文邮件不再记成美亚", () => {
    const got = extractMail({
      subject: "Your Amazon.de order 304-1234567-7654321 has been dispatched",
      from: "shipment-tracking@amazon.de",
      bodyText: "Order #304-1234567-7654321\nOrder Total: EUR 189,99",
    });
    expect(got).toMatchObject({
      platform: "Amazon.de",
      merchant: "amazon_de",
      orderNo: "304-1234567-7654321",
      currency: "EUR",
      amount: 189.99,
      statusHint: "运输中",
    });
  });

  it("英亚没有发件人时按订单号和币种判断", () => {
    const got = extractMail({
      subject: "Your Amazon order has shipped",
      bodyText: "Order #204-1234567-7654321\nTotal: £49.00",
    });
    expect(got).toMatchObject({ platform: "Amazon.co.uk", currency: "GBP", amount: 49 });
  });

  it("承运商通知提到 Amazon，但没有亚马逊链接和订单号，不算亚马逊邮件", () => {
    const got = extractMail({
      subject: "请提交Amazon跟踪单号为ESECMJ0000001的身份信息",
      from: "notice@carrier.example",
      bodyText: "You placed an order at Amazon. Your order was shipped.\nhttps://id.carrier.example/upload",
    });
    expect(got.merchant).not.toMatch(/^amazon/);
    expect(got.trackingNo).toBe("ESECMJ0000001");
  });

  it("认不出站时平台留空并提示", () => {
    const got = extractMail({ subject: "Your Amazon order has shipped", bodyText: "Order #999-1234567-7654321" });
    expect(got.platform).toBeUndefined();
    expect(got.merchant).toBe("amazon_unknown");
    expect(got.warnings.join()).toContain("站点");
  });
});

describe("按亚马逊订单号匹配", () => {
  const existing = [{ id: "a", mergeKey: "Amazon.com｜304-1234567-7654321", orderNo: "304-1234567-7654321", platform: "Amazon.com" }];

  it("老订单记错了站，新邮件仍更新它，不新建", () => {
    expect(decideMatch({ platform: "Amazon.de", orderNo: "304-1234567-7654321", existing })).toMatchObject({ result: "update", reason: "amazon_order_no", targetId: "a" });
  });

  it("认不出站的邮件也能更新已有订单", () => {
    expect(decideMatch({ orderNo: "304-1234567-7654321", existing })).toMatchObject({ result: "update", targetId: "a" });
  });

  it("非亚马逊平台不走这条", () => {
    expect(decideMatch({ platform: "iHerb", orderNo: "304-1234567-7654321", existing }).result).toBe("create");
  });
});
