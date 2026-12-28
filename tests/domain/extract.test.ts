import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractMail } from "../../src/domain/extract.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../p0/samples");

describe("extractMail (P2-3 merchants)", () => {
  it("extracts Amazon.co.jp order + ECMS tracking", () => {
    const got = extractMail({
      subject: "発送のお知らせ：Acme Fit Band（1/4）",
      from: "auto-confirm@amazon.co.jp",
      bodyText:
        "注文番号: 250-9001001-1001001\n追跡番号: ESECMJ1090001001\n配送業者: ECMS",
    });
    expect(got.platform).toBe("Amazon.co.jp");
    expect(got.orderNo).toBe("250-9001001-1001001");
    expect(got.trackingNo).toBe("ESECMJ1090001001");
    expect(got.carrier).toBe("ECMS");
    expect(got.merchant).toBe("amazon_jp");
  });

  it("extracts Chinese Amazon 已发货 item name even without order no", () => {
    const got = extractMail({
      subject: "已发货：“ELECOM 鼠标 无线”",
      bodyText: "您的亚马逊订单已发货，详情请登录账户查看。",
    });
    expect(got.platform).toBe("Amazon.co.jp");
    expect(got.itemName).toMatch(/ELECOM/);
    expect(got.orderNo).toBeUndefined();
    expect(got.statusHint).toBe("运输中");
  });

  it.each([
    ["已发货：“DEMO 杯” 和另外 1 件商品", "DEMO 杯"],
    ["已订购：“DEMO 保温杯 480m...”以及另外 2 件商品", "DEMO 保温杯 480m"],
    ["発送済み：「DEMO 保温杯...」ほか1点", "DEMO 保温杯"],
    ["Shipped: “DEMO Men's cup” and 1 more item", "DEMO Men's cup"],
    ["Dispatched: ‘DEMO Men’s cup’ and 1 more item", "DEMO Men’s cup"],
    ["Shipped: \"DEMO Men's cup\"", "DEMO Men's cup"],
  ])("标题引号里的才是名字，后面的「和另外几件」不算：%s", (subject, name) => {
    const mail = (body: string) => extractMail({ subject, from: "shipment-tracking@amazon.co.jp", bodyText: `您好\n订单编号 250-9600001-1000001\n${body}` });
    expect(mail("").itemName).toBe(name);
    expect(mail("* DEMO 折叠台灯 暖光 带底座 大号\n数量: 1\n900 JPY\n").items).toEqual([{ name: "DEMO 折叠台灯 暖光 带底座 大号", quantity: 1, unitPrice: 900, currency: "JPY" }]);
  });

  it("prefers full product title from Amazon body over truncated subject", () => {
    const full =
      "【国内正規品】Acme Racing アクメレーシング TM Sim Hub シム ハブ 最大アドオン4つ接続可能PS4/Xbox One 対応";
    const got = extractMail({
      subject: "已发货：“【国内正規品】Acme Racing...”",
      from: "shipment-tracking@amazon.co.jp",
      bodyText: [
        "您的包裹已发货！",
        "订单编号",
        "250-4965413-3688634",
        `* ${full}`,
        "数量: 1",
        "8909 JPY",
      ].join("\n"),
    });
    expect(got.orderNo).toBe("250-4965413-3688634");
    expect(got.itemName).toBe(full);
    expect(got.itemName?.includes("...")).toBe(false);
  });

  it("recovers Elgato full name from delivery-attempted body bullet", () => {
    const full =
      "Elgato 4K Pro Internal Capture Card, 8K60 Passthrough | 4K60 HDR10, HDMI 2.1, up to 1080p240 recording, VRR, barely latency, for dual PC setups";
    const got = extractMail({
      subject: "delivery attempted: ‘Elgato 4K Pro Internal...’",
      bodyText: [
        "Your delivery was attempted",
        "Order #",
        "305-9200813-5985130",
        `* ${full}`,
        "Quantity: 1",
      ].join("\n"),
    });
    expect(got.itemName).toBe(full);
  });

  it("does not treat refund body prose as item name", () => {
    const got = extractMail({
      subject: "配送途中： 订单编号 250-1510018-1362227",
      bodyText:
        "商品：，可以在配送时拒收包裹，包裹将自动退回仓库并处理退款。请注意，由于是个人原因退货，退款金额将扣除已支付的运费。如有其他问题，欢迎随时联系我们。",
    });
    expect(got.orderNo).toBe("250-1510018-1362227");
    expect(got.itemName).toBeUndefined();
  });

  it("extracts 订单编号 from 配送途中 subject and creates JP platform", () => {
    const got = extractMail({
      subject: "配送途中： 订单编号 250-2042492-7099859",
      bodyText: "包裹正在运输中",
    });
    expect(got.platform).toBe("Amazon.co.jp");
    expect(got.orderNo).toBe("250-2042492-7099859");
  });

  it("extracts Buy&Ship TBA from consolidation notice", () => {
    const got = extractMail({
      subject: "货件可进行集运操作提示｜TBA9001002001",
      bodyText: "运单 TBA9001002001 已到达香港仓库（分拣中心）。",
    });
    expect(got.platform).toBe("Buy&Ship");
    expect(got.trackingNo).toBe("TBA9001002001");
    expect(got.carrier).toBe("Buy&Ship");
    expect(got.merchant).toBe("buyship");
    expect(got.statusHint).toBe("待集运");
  });

  it("extracts Amazon.com order and UPS tracking", () => {
    const got = extractMail({
      subject: "Your Amazon.com order 112-9001002-2002002",
      bodyText: "Order #112-9001002-2002002\nItem: Fitness Tracker\nTotal: USD 219.99",
    });
    expect(got.platform).toBe("Amazon.com");
    expect(got.orderNo).toBe("112-9001002-2002002");
    expect(got.currency).toBe("USD");
  });

  it("aligns platform/orderNo/tracking with P0 Amazon & Buy&Ship expected", () => {
    const emails = readdirSync(join(root, "emails")).filter((f) =>
      f.endsWith(".json"),
    );
    let checked = 0;
    for (const file of emails) {
      const email = JSON.parse(
        readFileSync(join(root, "emails", file), "utf8"),
      );
      const expected = JSON.parse(
        readFileSync(
          join(root, "expected", `${email.id}.expected.json`),
          "utf8",
        ),
      );
      const plat = expected.extract?.platform as string | undefined;
      if (
        !plat ||
        !["Amazon.co.jp", "Amazon.com", "Buy&Ship"].includes(plat)
      ) {
        continue;
      }
      checked += 1;
      const got = extractMail(email);
      expect(got.platform, email.id).toBe(plat);
      if (expected.extract.orderNo) {
        expect(got.orderNo, email.id).toBe(expected.extract.orderNo);
      }
      if (expected.extract.trackingNo) {
        expect(got.trackingNo, email.id).toBe(expected.extract.trackingNo);
      }
    }
    expect(checked).toBeGreaterThan(10);
  });
});
