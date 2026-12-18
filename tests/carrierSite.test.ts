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
