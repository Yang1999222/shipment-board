import { beforeEach, describe, expect, it } from "vitest";
import {
  carrierFamily,
  carrierMismatch,
  dismissMismatch,
  isMismatchDismissed,
} from "../src/lib/carrierCheck.ts";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  },
});

// Made-up numbers: 200000000001 passes only the Yamato check digit, 123456789012 only FedEx's.
const YAMATO_ONLY = "200000000001";
const FEDEX_ONLY = "123456789012";
const IMPB = "9400115901047177598206";

describe("carrierFamily", () => {
  it("knows board names, chips and Japanese spellings", () => {
    expect(carrierFamily("FedEx")).toBe("fedex");
    expect(carrierFamily("黑猫（Yamato）")).toBe("yamato");
    expect(carrierFamily("由ヤマト運輸配送")).toBe("yamato");
    expect(carrierFamily("UPS（USPS 派送）")).toBe("ups-usps");
    expect(carrierFamily("中国邮政 EMS")).toBe("ems");
    expect(carrierFamily("Acme 物流")).toBeNull();
    expect(carrierFamily("")).toBeNull();
  });
});

describe("carrierMismatch", () => {
  it("12 digits: FedEx with a Yamato-only check digit → 黑猫, and the other way round", () => {
    expect(carrierMismatch("FedEx", YAMATO_ONLY)?.carrier).toBe("黑猫（Yamato）");
    expect(carrierMismatch("黑猫", FEDEX_ONLY)?.carrier).toBe("FedEx");
    expect(carrierMismatch("FedEx", FEDEX_ONLY)).toBeNull();
    expect(carrierMismatch("ヤマト運輸", YAMATO_ONLY)).toBeNull();
  });

  it("UPS 1Z, SF and USPS barcode numbers under another carrier", () => {
    expect(carrierMismatch("FedEx", "1Z999AA10123456784")?.carrier).toBe("UPS");
    expect(carrierMismatch("UPS", "1z999aa10123456784")).toBeNull();
    expect(carrierMismatch("DHL", "SF1234567890")?.carrier).toBe("顺丰速运");
    expect(carrierMismatch("FedEx", IMPB)?.carrier).toBe("USPS");
    expect(carrierMismatch("USPS", IMPB)).toBeNull();
    expect(carrierMismatch("UPS（USPS 派送）", IMPB)).toBeNull();
    expect(carrierMismatch("UPS", IMPB)).toBeNull();
  });

  it("international mail numbers only flag couriers", () => {
    expect(carrierMismatch("FedEx", "EE123456789JP")?.carrier).toBe("日本邮政");
    expect(carrierMismatch("DHL", "RR123456789CN")?.carrier).toBe("中国邮政 EMS");
    expect(carrierMismatch("日本邮政", "EE123456789JP")).toBeNull();
    expect(carrierMismatch("中国邮政", "RR123456789CN")).toBeNull();
    expect(carrierMismatch("FedEx", "EE123456789DE")).toBeNull();
  });

  it("stays quiet when the carrier is empty, unknown or the number unclear", () => {
    expect(carrierMismatch("", YAMATO_ONLY)).toBeNull();
    expect(carrierMismatch("Acme 物流", "1Z999AA10123456784")).toBeNull();
    expect(carrierMismatch("FedEx", "")).toBeNull();
    expect(carrierMismatch("DHL", "1234567890")).toBeNull();
  });
});

describe("dismiss", () => {
  beforeEach(() => localStorage.clear());

  it("is remembered per package, carrier and number", () => {
    expect(isMismatchDismissed("p1", "FedEx", YAMATO_ONLY)).toBe(false);
    dismissMismatch("p1", "FedEx", YAMATO_ONLY);
    expect(isMismatchDismissed("p1", "FedEx", YAMATO_ONLY)).toBe(true);
    expect(isMismatchDismissed("p1", "FedEx ", ` ${YAMATO_ONLY}`)).toBe(true);
    expect(isMismatchDismissed("p1", `FedEx · ${YAMATO_ONLY}`, YAMATO_ONLY)).toBe(true);
    expect(isMismatchDismissed("p1", "DHL", YAMATO_ONLY)).toBe(false);
    expect(isMismatchDismissed("p2", "FedEx", YAMATO_ONLY)).toBe(false);
  });
});
