/** v2.34.1 UPS Ground Saver（USPS 派送）的 22 位单号能认出来。号码都是编造的，只是校验位对。 */
import { describe, expect, it } from "vitest";
import { UPS_USPS_CARRIER, findUspsImpb, isUspsImpb, uspsImpb } from "../src/domain/uspsImpb.ts";
import { carrierOfficialUrl, guessCarrier } from "../src/lib/tracking.ts";
import { collectTrackingNos } from "../src/lib/pasteParse.ts";
import { extractMail } from "../src/domain/extract.ts";
import { carrierSite } from "../src/lib/carrierSite.ts";
// @ts-expect-error plain .mjs helper without types
import { guessCarrier as guessCarrierNode } from "../scripts/track-helpers.mjs";
import { afterShipSlug } from "../scripts/providers/aftership.mjs";

const A = "9300100000000000000007"; // 22 位，93 开头
const B = "9400100000000000000129"; // 22 位，94 开头
const C = "92001900000000000000012347"; // 26 位

describe("USPS 条码单号（UPS Ground Saver）", () => {
  it("checks the format and the check digit", () => {
    expect(isUspsImpb(A)).toBe(true);
    expect(isUspsImpb(B)).toBe(true);
    expect(isUspsImpb(C)).toBe(true);
    // One digit off: the check digit no longer fits.
    expect(isUspsImpb("9300100000000000000008")).toBe(false);
    expect(isUspsImpb("9300100000000000000017")).toBe(false);
    // Wrong lead, too short, letters.
    expect(isUspsImpb("9100100000000000000007")).toBe(false);
    expect(isUspsImpb("930010000000000000007")).toBe(false);
    expect(isUspsImpb("1Z999AA10123456784")).toBe(false);
    // Groups of four, and the 420 + ZIP prefix on some labels.
    expect(uspsImpb("9300 1000 0000 0000 0000 07")).toBe(A);
    expect(uspsImpb(`42012345${A}`)).toBe(A);
    expect(uspsImpb(`420123456789${A}`)).toBe(A);
  });

  it("finds them in text, whole or grouped, and only real ones", () => {
    expect(findUspsImpb(`Tracking number: 9300 1000 0000 0000 0000 07\nPhone 9300100000000000000008`)).toEqual([A]);
    expect(findUspsImpb(`${A} and ${B}`)).toEqual([A, B]);
    expect(findUspsImpb("订单 503-1234567-8901234 手机 13800000000")).toEqual([]);
  });

  it("names the carrier in the page and on the server", () => {
    expect(guessCarrier(A)).toEqual({ id: "ups-usps", name: UPS_USPS_CARRIER, confidence: "medium" });
    expect(guessCarrier(" 9300 1000 0000 0000 0000 07 ")?.id).toBe("ups-usps");
    expect(guessCarrierNode(A)?.name).toBe(UPS_USPS_CARRIER);
    expect(guessCarrierNode("9300100000000000000008")).toBeNull();
    // 1Z numbers stay plain UPS.
    expect(guessCarrier("1Z999AA10123456784")?.name).toBe("UPS");
    expect(guessCarrier("9300100000000000000008")).toBeNull();
    expect(carrierOfficialUrl(A)).toContain("ups.com/track");
    expect(carrierSite(UPS_USPS_CARRIER, A)?.label).toBe("UPS 官网");
  });

  it("is picked up from pasted text and mail", () => {
    expect(collectTrackingNos(`Tracking number: 9300 1000 0000 0000 0000 07`)).toEqual([A]);
    expect(collectTrackingNos(`UPS Ground Saver ${B}`)).toEqual([B]);
    const mail = extractMail({
      subject: "Your Acme order has shipped",
      from: "orders@example.com",
      bodyText: `Order #112-1234567-1234567\nShipped with UPS Ground Saver\nTracking number: 9300 1000 0000 0000 0000 07`,
    });
    expect(mail.trackingNo).toBe(A);
    expect(mail.carrier === UPS_USPS_CARRIER || /ups/i.test(mail.carrier || "")).toBe(true);
  });

  it("asks AfterShip for USPS, the others detect it themselves", () => {
    expect(afterShipSlug(UPS_USPS_CARRIER)).toBe("usps");
    expect(afterShipSlug("UPS")).toBe("ups");
  });
});
