import { trackedCarrierKey } from "../../shared/domain/names.ts";
import { guessCarrier, sureCarrier } from "../../shared/domain/tracking.ts";

/**
 * v2.61.1 看板上的承运商名称 → TrackingMore courier_code。
 * 代码核对自 TrackingMore 官网承运商清单（download-couriers.php，2026-12-17；DPD、顺丰国际 2026-12-30）。
 * 认不出的名称返回 undefined：交给 TrackingMore 按单号识别，和以前一样。
 */

/** 按顺序匹配：前面的更具体（「UPS（USPS 派送）」要先于 UPS、USPS 判断）。 */
const RULES = [
  [/usps\s*派送|(?<!ups.*?)ups.*usps/i, "ups"],
  [/fedex|联邦快递|フェデックス/i, "fedex"],
  [/^ups\b|^ups$|\bups\b|联合包裹/i, "ups"],
  [/usps|美国邮政/i, "usps"],
  [/dhl|敦豪/i, "dhl"],
  // v3.18.1 顺丰国际、DPD 中国各有各的代码，不用额外资料；国内顺丰要手机号后四位，别国的 DPD 要邮编（先不列，照旧让它认）
  [/顺丰国际|\bsf[\s-]*(?:express[\s-]*)?(?:international|intl)|sfb2c/i, "sfb2c"],
  [/dpd.*(?:中国|china|\bcn\b)/i, "dpd-china"],
  [/dpd.*(?:香港|\bhk\b|hong\s*kong)/i, "dpd-hk"],
  [/dpd.*(?:英国|\buk\b)/i, "dpd-uk"],
  [/顺丰|sf[\s-]?express|^sf$/i, "sf-express"],
  [/\bems\b|中国邮政\s*ems|邮政\s*ems/i, "china-ems"],
  [/中国邮政|china\s*post/i, "china-post"],
  [/日本邮政|日本郵便|japan\s*post/i, "japan-post"],
  [/yamato|ヤマト|黑猫|クロネコ/i, "taqbin-jp"],
  [/sagawa|佐川/i, "sagawa"],
  [/圆通|\byto\b/i, "yto"],
  [/中通|\bzto\b/i, "zto"],
  [/申通|\bsto\b/i, "sto"],
  [/韵达|yunda/i, "yunda"],
  [/京东|\bjd\b/i, "jd-logistics"],
  [/菜鸟|cainiao/i, "cainiao"],
  [/4px|递四方/i, "4px"],
];

/** 认得出的承运商 → TrackingMore 代码；认不出返回 undefined。 */
export function trackingMoreCourier(carrierHint) {
  const hint = String(carrierHint || "").trim();
  if (!hint) return undefined;
  for (const [re, code] of RULES) if (re.test(hint)) return code;
  return undefined;
}

/** 同一家的几个代码：哪条登记着都算对得上。单号分不出国内顺丰和顺丰国际，看板按单号填的一律是「顺丰速运」。 */
const SAME = [["sf-express", "sfb2c"]];

/** 要的那家和它的同家，要的排最前；没指定是空的。 */
export function trackingMoreFamily(code) {
  if (!code) return [];
  return [code, ...(SAME.find((g) => g.includes(code)) ?? []).filter((c) => c !== code)];
}

/**
 * v3.18.7 看板上的承运商名称 → 17TRACK 的数字代码，后面注的是官方清单里的名字。
 * 核对自 17TRACK 公开的承运商清单（res.17track.net/asset/carrier/info/apicarrier.all.json，2026-12-31）。
 *
 * 一个名字对得上清单里好几家的不写，让 17TRACK 按单号认（登记错一家要多花额度）：
 * 顺丰（国际 100012、国内 190766，看板分不出）、DHL（Express、Paket、eCommerce……）、极兔（各国各一个）、
 * 菜鸟（三个）、韵达（只有快运和国际）、没写国家的 DPD / GLS / Hermes、「UPS（USPS 派送）」；
 * 「中国邮政 EMS」是看单号格式猜的，别国邮政的单号也在里面。
 */
const CODES_17 = new Map(
  [
    ["中通快递", 190455], // ZTO Express 中通快递
    ["圆通速递", 190157], // YTO Express 圆通速递
    ["申通快递", 190324], // STO Express 申通快递
    ["京东物流", 191121], // JD Logistics 京东物流
    ["黑猫（Yamato）", 100062], // Yamato (ヤマト運輸)
    ["佐川急便", 100040], // Sagawa (佐川急便)
    ["日本邮政", 10021], // Japan Post
    ["UPS", 100002], // UPS
    ["FedEx", 100003], // FedEx 联邦快递
    ["USPS", 21051], // USPS
    ["DPD 中国", 101032], // DPD (CN)
    ["ECMS", 190168], // ECMS 易客满
    ["中国邮政", 3011], // China Post 中国邮政
    ["DHL Paket", 7041], // DHL Paket
    ["Royal Mail", 11031], // Royal Mail 英国皇家邮政
    ["Parcelforce", 11033], // Parcelforce
    ["Evri", 100331], // EVRi
    ["4PX", 190094], // 4PX 递四方
    ["递四方", 190094],
  ].map(([name, code]) => [trackedCarrierKey(name), code]),
);
/** 要手机号后四位的（同一处的 additional_parameters.json：国内顺丰 190766、中通 190455） */
const PHONE_17 = new Set(["顺丰速运", "中通快递"].map(trackedCarrierKey));

/**
 * 登记到 17TRACK 时带什么。code：没有 = 让它认；sure = false：这个名字和光凭几位数字猜的一样（12 位的 FedEx、黑猫），
 * 先让 17TRACK 认；phone：这家要手机号后四位。
 */
export function seventeenTrackCarrier(carrierHint, trackingNo) {
  const key = trackedCarrierKey(carrierHint);
  const code = CODES_17.get(key);
  const guess = guessCarrier(String(trackingNo ?? ""));
  const guessed = Boolean(guess) && !sureCarrier(String(trackingNo ?? "")) && trackedCarrierKey(guess.name) === key;
  return { code, sure: Boolean(code) && !guessed, phone: PHONE_17.has(key) };
}
