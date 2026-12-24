/**
 * v3.7 两张单是不是同一单：比订单号（orderNoKey），再看平台。
 *
 * - 亚马逊四站之间同号就是同一单（站点认错过、只写了「亚马逊」也算）。
 * - 别的平台要平台也一样；两边都写了账号、账号又不同的，不算。
 * - 单号像亚马逊的（3-7-7），平台还是「邮件导入」这类没认出时代填的，也算亚马逊。
 * - 「-1」「-2」后缀是人为分的包裹，orderNoKey 不一样，自然不算。
 * - 核实队列里点「拆分新建」的，是人说了要分开的，不算。
 */
import { isAmazonOrderNo, siteFromPlatform } from "./amazonSite.ts";
import { isPlaceholderPlatform, platformKey, platformName } from "./names.ts";
import { cleanOrderNo, orderNoKey, wholeOrderNo } from "./orderNo.ts";

export type OrderRef = { platform?: string | null; orderNo?: string | null; accountKey?: string | null };

const AMAZON_ANY = /^(amazon|亚马逊|亞馬遜|アマゾン)$/;
/** 核实队列建单时写的记号，不是真的账号：review|split|…、trk|confirm_create|… */
const REVIEW_MARK = /^(?:review|trk)\|/;

export const isSplitOnPurpose = (accountKey: string | null | undefined): boolean => /^(?:review|trk)\|split\|/.test(accountKey ?? "");
export const realAccount = (accountKey: string | null | undefined): string => {
  const a = String(accountKey ?? "").trim();
  return REVIEW_MARK.test(a) ? "" : a;
};
/** 平台没填，或者是没认出来时代填的字。 */
export const isStandInPlatform = (platform: string | null | undefined): boolean => !platformKey(platform) || isPlaceholderPlatform(platform);
export const isAmazonPlatform = (platform: string | null | undefined): boolean => Boolean(siteFromPlatform(platformName(platform))) || AMAZON_ANY.test(platformKey(platform));

/** 同一单的这个值一样；空 = 单号太短或没写平台，认不出，不参与比较。 */
export function sameOrderKey(o: OrderRef): string {
  const no = orderNoKey(o.orderNo);
  if (!no) return "";
  if (isAmazonPlatform(o.platform) || (isStandInPlatform(o.platform) && isAmazonOrderNo(cleanOrderNo(o.orderNo)))) return `amazon｜${no}`;
  const platform = platformKey(o.platform);
  return platform ? `${platform}｜${no}` : "";
}

/** 两边都写了账号、又不一样。亚马逊的单号全站唯一，不看账号。 */
const otherAccount = (key: string, a: OrderRef, b: OrderRef) => {
  if (key.startsWith("amazon｜")) return false;
  const x = realAccount(a.accountKey);
  const y = realAccount(b.accountKey);
  return Boolean(x && y && x !== y);
};

export const isSameOrder = (a: OrderRef, b: OrderRef): boolean => {
  const key = sameOrderKey(a);
  return Boolean(key) && sameOrderKey(b) === key && !otherAccount(key, a, b);
};

/** 已有的单里哪些和这一单是同一单。人为拆开的那些，只有它们自己对得上时才算。 */
export function findSameOrders<T extends OrderRef>(target: OrderRef, existing: readonly T[]): T[] {
  if (!sameOrderKey(target)) return [];
  const hits = existing.filter((o) => isSameOrder(target, o));
  const whole = hits.filter((o) => !isSplitOnPurpose(o.accountKey));
  return whole.length ? whole : hits;
}

/**
 * 两张单是不是一个订单拆开记的：号一样、有一张是核实队列里拆分新建的，或者一张是「号」、另一张是「号-2」。
 * 两张都带后缀的，只认亚马逊的号：别家的「2026-11」「2026-12」可能就是两个订单。
 */
export function isSplitPair(a: OrderRef, b: OrderRef): boolean {
  const [x, y] = [orderNoKey(a.orderNo), orderNoKey(b.orderNo)];
  if (!x || !y) return false;
  if (x === y) return isSplitOnPurpose(a.accountKey) || isSplitOnPurpose(b.accountKey);
  const [p, q] = [wholeOrderNo(a.orderNo), wholeOrderNo(b.orderNo)];
  return orderNoKey(p) === y || orderNoKey(q) === x || (isAmazonOrderNo(p) && orderNoKey(p) === orderNoKey(q));
}
