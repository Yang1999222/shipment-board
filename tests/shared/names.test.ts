import { describe, expect, it } from "vitest";
import { CARRIER_NAMES, carrierKey, carrierName, isPlaceholderPlatform, nameLabels, platformKey } from "../../shared/domain/names.ts";
import { carrierFamily } from "../../src/lib/carrierCheck.ts";

describe("承运商写法统一", () => {
  it("大小写和常见叫法认成一种", () => {
    for (const [raw, want] of [
      ["ecms", "ECMS"], [" ECMS ", "ECMS"], ["ECMS Express", "ECMS"], ["fedex", "FedEx"], ["联邦快递", "FedEx"], ["DHL Express", "DHL"],
      ["顺丰", "顺丰速运"], ["顺丰快递", "顺丰速运"], ["SF Express", "顺丰速运"], ["ヤマト運輸", "黑猫（Yamato）"], ["黑猫(Yamato)", "黑猫（Yamato）"],
      ["中国邮政 / EMS", "中国邮政 EMS"], ["UPS（USPS 派送）", "UPS（USPS 派送）"], ["ups", "UPS"], ["中通", "中通快递"],
      ["DPD China", "DPD 中国"], ["dpd中国", "DPD 中国"], ["dpd-china", "DPD 中国"], ["SF International", "顺丰国际"], ["sfb2c", "顺丰国际"], ["DPD", "DPD"],
    ]) expect(carrierName(raw), raw).toBe(want);
    expect(carrierKey("ecms")).toBe(carrierKey("ECMS"));
  });
  it("认不出的、只是名字里带着承运商的，不改意思", () => {
    for (const raw of ["DHL 转运部", "示例转运", "（甲）物流", "EMS", "顺丰快运"]) expect(carrierName(raw)).toBe(raw);
    expect(carrierName("  示例   转运 ")).toBe("示例 转运");
    expect(carrierName(null)).toBe("");
    expect(carrierName("中国邮政")).toBe("中国邮政");
  });
  it("统一写法再过一遍不变，识别家族也不变", () => {
    for (const n of CARRIER_NAMES) expect(carrierName(n)).toBe(n);
    for (const raw of ["顺丰", "ヤマト運輸", "中国邮政 / EMS", "fedex"]) expect(carrierFamily(carrierName(raw))).toBe(carrierFamily(raw));
  });
});

it("只差空格大小写的平台用最多的那种写法", () => {
  const label = nameLabels("platform", ["DemoShop", "Demo Shop", "Demo Shop", "amazon.co.jp"]);
  expect(label("demoshop")).toBe("Demo Shop");
  expect(label("日亚")).toBe("Amazon.co.jp");
  expect(label("别的店")).toBe("别的店");
  expect(platformKey("DemoShop")).toBe(platformKey("Demo Shop"));
  expect(isPlaceholderPlatform("邮件导入")).toBe(true);
  expect(isPlaceholderPlatform("Amazon.de")).toBe(false);
});
