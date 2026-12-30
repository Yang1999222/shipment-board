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
