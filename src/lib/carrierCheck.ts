/**
 * v2.63.0 承运商可能填错：单号的格式或校验位和填的承运商明显对不上时给出建议。
 *
 * 只在有把握时提示（承运商认得出，单号特征明确）；认不出的承运商（转运商名、
 * 「Acme 物流」之类）不提示。建议值和「常用承运商标签」一致，点一下就能改。
 */
import { isUspsImpb } from "../domain/uspsImpb.ts";
import { fedex12CheckOk, normalizeTrackingNo, yamatoCheckOk } from "./tracking.ts";

export type CarrierFamily =
  | "ups-usps"
  | "fedex"
  | "ups"
  | "usps"
  | "dhl"
  | "sf"
  | "ems"
  | "china-post"
  | "japan-post"
  | "yamato"
  | "sagawa";

/** Same order as scripts/providers/carrierCodes.mjs: more specific first. */
const FAMILY_RULES: [RegExp, CarrierFamily][] = [
  [/usps\s*派送|(?<!ups.*?)ups.*usps/i, "ups-usps"],
  [/fedex|联邦快递|フェデックス/i, "fedex"],
  [/^ups\b|^ups$|\bups\b|联合包裹/i, "ups"],
  [/usps|美国邮政/i, "usps"],
  [/dhl|敦豪/i, "dhl"],
  [/顺丰|sf[\s-]?express|^sf$/i, "sf"],
  [/\bems\b|中国邮政\s*ems|邮政\s*ems/i, "ems"],
  [/中国邮政|china\s*post/i, "china-post"],
  [/日本邮政|日本郵便|japan\s*post/i, "japan-post"],
  [/yamato|ヤマト|黑猫|クロネコ/i, "yamato"],
  [/sagawa|佐川/i, "sagawa"],
];

export function carrierFamily(carrier: string | null | undefined): CarrierFamily | null {
  const c = String(carrier || "").trim();
  if (!c) return null;
  for (const [re, family] of FAMILY_RULES) if (re.test(c)) return family;
  return null;
}

export type CarrierSuggestion = {
  /** Value to save, as on the 常用承运商 chips. */
  carrier: string;
  /** Why, in one sentence. */
  reason: string;
};

const POST_BY_COUNTRY: Record<string, { carrier: string; families: CarrierFamily[] }> = {
  JP: { carrier: "日本邮政", families: ["japan-post"] },
  CN: { carrier: "中国邮政 EMS", families: ["ems", "china-post"] },
  US: { carrier: "USPS", families: ["usps", "ups-usps"] },
};

/**
 * A better carrier for this number, or null when the carrier looks right, is
 * empty or not one we know.
 */
export function carrierMismatch(
  carrier: string | null | undefined,
  trackingNo: string | null | undefined,
): CarrierSuggestion | null {
  const family = carrierFamily(carrier);
  const n = normalizeTrackingNo(String(trackingNo || ""));
  if (!family || !n) return null;

  if (/^\d{12}$/.test(n)) {
    const yamato = yamatoCheckOk(n);
    const fedex = fedex12CheckOk(n);
    if (family === "fedex" && yamato && !fedex) {
      return { carrier: "黑猫（Yamato）", reason: "这个 12 位单号的校验位符合黑猫（Yamato），不符合 FedEx。" };
    }
    if (family === "yamato" && fedex && !yamato) {
      return { carrier: "FedEx", reason: "这个 12 位单号的校验位符合 FedEx，不符合黑猫（Yamato）。" };
    }
    return null;
  }

  if (/^1Z[0-9A-Z]{16}$/.test(n)) {
    if (family === "ups" || family === "ups-usps") return null;
    return { carrier: "UPS", reason: "1Z 开头的 18 位单号是 UPS 的。" };
  }

  if (/^SF\d{10,15}$/.test(n)) {
    if (family === "sf") return null;
    return { carrier: "顺丰速运", reason: "SF 开头的单号是顺丰的。" };
  }

  if (isUspsImpb(n)) {
    if (family === "usps" || family === "ups-usps" || family === "ups") return null;
    return { carrier: "USPS", reason: "这是 USPS 的条码单号（92–95 开头，校验位对得上）。" };
  }

  const s10 = /^[A-Z]{2}\d{9}([A-Z]{2})$/.exec(n);
  if (s10) {
    const post = POST_BY_COUNTRY[s10[1]!];
    if (!post || post.families.includes(family)) return null;
    // Couriers never use this format; another country's post may hand over, so only flag couriers.
    if (!["fedex", "ups", "dhl", "sf", "yamato", "sagawa"].includes(family)) return null;
    return { carrier: post.carrier, reason: `这是国际邮件单号（${s10[1]} 结尾，由当地邮政寄出）。` };
  }

  return null;
}

/** 「忽略」 is remembered per package + carrier + number, in this browser. */
const DISMISS_KEY = "wuliu.carrierMismatch.dismissed";

/** By carrier family, so 「FedEx」 and 「FedEx · 单号」 (as lists show it) are the same. */
function dismissKey(packageId: string, carrier: string, trackingNo: string): string {
  return `${packageId}|${carrierFamily(carrier) ?? carrier.trim()}|${normalizeTrackingNo(trackingNo)}`;
}

function readDismissed(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function isMismatchDismissed(packageId: string, carrier: string, trackingNo: string): boolean {
  return readDismissed().includes(dismissKey(packageId, carrier, trackingNo));
}

export function dismissMismatch(packageId: string, carrier: string, trackingNo: string): void {
  const next = [...readDismissed().filter((k) => k !== dismissKey(packageId, carrier, trackingNo)), dismissKey(packageId, carrier, trackingNo)];
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify(next.slice(-200)));
  } catch {
    /* storage full or off: the note just shows again */
  }
}
