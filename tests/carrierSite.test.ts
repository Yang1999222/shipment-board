import { carrierOfficialUrl } from "../src/lib/tracking.ts";
import { describe, expect, it } from "vitest";
import { carrierSite } from "../src/lib/carrierSite.ts";

describe("carrierSite", () => {
  it("links known carriers with the number filled in", () => {
    expect(carrierSite("UPS", "1Z999AA10123456784")).toEqual({
      label: "UPS 官网",
      url: "https://www.ups.com/track?tracknum=1Z999AA10123456784",
    });
    expect(carrierSite("顺丰速运", "1234567890")?.label).toBe("顺丰官网");
    expect(carrierSite("SF", "1234567890")?.url).toContain("/waybill-detail/1234567890");
    expect(carrierSite("Japan Post · EMS", "1234567890")?.label).toBe("日本邮政官网");
  });

  it("falls back to 17TRACK and escapes the number", () => {
    expect(carrierSite("Acme Express", "AB 12/3")).toEqual({
      label: "17TRACK",
      url: "https://t.17track.net/zh-cn#nums=AB%2012%2F3",
    });
  });

  it("no number: no link", () => {
    expect(carrierSite("UPS", "")).toBeNull();
    expect(carrierSite("UPS", undefined)).toBeNull();
  });
});

describe("v3.18.1 写明了承运商的，不给成别家的官网", () => {
  it("DPD 中国的 11 位单号不指到 DHL，佐川的 12 位不指到 FedEx", () => {
    expect(carrierOfficialUrl("10000000001", "DPD China")).toBeNull();
    expect(carrierOfficialUrl("100000000007", "佐川急便")).toBeNull();
  });

  it("顺丰国际照样去顺丰官网；没写承运商、写的是转运商的，照旧按单号猜", () => {
    expect(carrierOfficialUrl("SF1000000000001", "顺丰国际")).toContain("sf-express.com");
    expect(carrierOfficialUrl("10000000001")).toContain("dhl.com");
    expect(carrierOfficialUrl("10000000001", "示例转运")).toContain("dhl.com");
  });
});
