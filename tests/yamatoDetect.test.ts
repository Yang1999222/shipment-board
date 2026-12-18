/** v2.48.0 12 位纯数字按校验位分黑猫 / FedEx（编造的单号）。 */
import { describe, expect, it } from "vitest";
import { carrierOfficialUrl, fedex12CheckOk, guessCarrier, yamatoCheckOk } from "../src/lib/tracking.ts";
import { carrierSite } from "../src/lib/carrierSite.ts";
// @ts-expect-error -- plain .mjs helper used by the server routes
import * as helpers from "../scripts/track-helpers.mjs";

// 前 11 位 12345678901 mod 7 = 3 → 黑猫校验位 3；FedEx 的校验位是 2
const YAMATO = "123456789013";
const FEDEX = "123456789012";

describe("Yamato vs FedEx 12-digit numbers", () => {
  it("checks both check digits", () => {
    expect(yamatoCheckOk(YAMATO)).toBe(true);
    expect(fedex12CheckOk(YAMATO)).toBe(false);
    expect(fedex12CheckOk(FEDEX)).toBe(true);
    expect(yamatoCheckOk(FEDEX)).toBe(false);
    expect(yamatoCheckOk("12345678901")).toBe(false);
  });

  it("guesses Yamato only when its check digit fits and FedEx's does not", () => {
    expect(guessCarrier(YAMATO)?.name).toBe("ヤマト運輸");
    expect(guessCarrier(` ${YAMATO.slice(0, 4)} ${YAMATO.slice(4, 8)} ${YAMATO.slice(8)} `)?.name).toBe("ヤマト運輸");
    expect(guessCarrier("1234-5678-9013")?.name).toBe("ヤマト運輸");
    expect(guessCarrier(FEDEX)?.name).toBe("FedEx");
    // 两个都对不上：保持以前的判断（FedEx）
    expect(guessCarrier("123456789016")?.name).toBe("FedEx");
    expect(guessCarrier("123456789012345")?.name).toBe("FedEx");
    expect(carrierOfficialUrl(YAMATO)).toContain("kuronekoyamato");
  });

  it("server-side helper agrees", () => {
    expect(helpers.guessCarrier(YAMATO)?.name).toBe("ヤマト運輸");
    expect(helpers.guessCarrier(FEDEX)?.name).toBe("FedEx");
    expect(helpers.carrierOfficialUrl(YAMATO)).toContain("kuronekoyamato");
  });

  it("links the Yamato site from the detail page", () => {
    expect(carrierSite("ヤマト運輸", YAMATO)).toEqual({
      label: "ヤマト運輸官网",
      url: `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${YAMATO}`,
    });
  });
});
