/** v3.7 平台、承运商写法统一：同一个名字的几种写法（大小写、空格、中文叫法）显示和存成一种。 */
import { AMAZON_SITES, siteFromPlatform } from "./amazonSite.ts";
import { memoText } from "./memo.ts";

/** 看不见的字符和多余空白去掉，别的字不动。 */
const trimmed = (s: string | null | undefined) => String(s ?? "").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
const tidy = (s: string | null | undefined) => trimmed(String(s ?? "").normalize("NFKC"));

/** 存库和显示用的名字：亚马逊四站统一成 Amazon.co.jp 这种，别的只去掉多余空白。 */
const platformOf = memoText((raw) => {
  const site = siteFromPlatform(tidy(raw));
  return site ? AMAZON_SITES[site].platform : tidy(raw);
});
export const platformName = (raw: string | null | undefined): string => platformOf(String(raw ?? ""));

/** 分组、筛选、比较用：「DemoShop」和「Demo Shop」是同一个。 */
export const platformKey = (raw: string | null | undefined): string => platformName(raw).replace(/\s/g, "").toLowerCase();

/** 没认出平台时代填的字，不是真的平台。 */
const PLACEHOLDERS = new Set(["本地录入", "邮件导入", "表格导入", "manual", "local"]);
export const isPlaceholderPlatform = (raw: string | null | undefined): boolean => PLACEHOLDERS.has(platformKey(raw));

/** 常见承运商的统一写法（选择标签、输入联想也用这一份）和别的叫法。 */
const CARRIER_ALIASES: Record<string, string[]> = {
  顺丰速运: ["顺丰", "順豐", "sf"],
  顺丰国际: ["SF International", "SF Express International", "SF Intl", "sfb2c"],
  中通快递: ["中通", "zto"],
  圆通速递: ["圆通", "yto"],
  韵达快递: ["韵达", "yunda"],
  申通快递: ["申通", "sto"],
  极兔速递: ["极兔", "j&t"],
  京东物流: ["京东", "jd"],
  "中国邮政 EMS": ["中国邮政 / EMS", "邮政 EMS", "China Post EMS"],
  "黑猫（Yamato）": ["yamato", "yamato transport", "ヤマト", "ヤマト運輸", "クロネコヤマト", "黑猫", "黑猫宅急便"],
  佐川急便: ["sagawa", "佐川"],
  日本邮政: ["日本郵便", "Japan Post", "ゆうパック"],
  UPS: ["ups 国际", "联合包裹"],
  FedEx: ["federal express", "fedex international", "fedex 国际", "联邦快递", "联邦", "フェデックス"],
  DHL: ["dhl 国际", "敦豪"],
  USPS: ["美国邮政"],
  "DPD 中国": ["DPD China", "DPD CN", "DPD（中国）"],
  "UPS（USPS 派送）": [],
  ECMS: ["易客满", "易客滿", "ECMS（易客满）", "ecms global"],
  中国邮政: ["China Post"],
};
export const CARRIER_NAMES: readonly string[] = Object.keys(CARRIER_ALIASES);

const letters = (s: string) => s.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}&]/gu, "");
/** 「顺丰快递」「DHL Express」：后面这几个字去掉再认一次。整串都对得上才算，「DHL 转运部」不动。 */
const SUFFIX = /(?:快递|快遞|速递|速运|物流|express|logistics)$/;
const CARRIER_BY_ALIAS = new Map(Object.entries(CARRIER_ALIASES).flatMap(([name, more]) => [name, ...more].map((a) => [letters(a), name] as const)));

/** 存库和显示用的承运商名：认得出的统一成一种，认不出的只去掉多余空白。 */
const carrierOf = memoText((raw) => {
  const k = letters(raw);
  return CARRIER_BY_ALIAS.get(k) ?? CARRIER_BY_ALIAS.get(k.replace(SUFFIX, "")) ?? trimmed(raw);
});
export const carrierName = (raw: string | null | undefined): string => carrierOf(String(raw ?? ""));

/** 这个包裹真正的承运商：承运商一格里写的就是运单号的，当没填（v3.9.1 以前页面会这么存）。 */
export function realCarrier(raw: string | null | undefined, trackingNo: string | null | undefined): string {
  const name = carrierName(raw);
  return name && trackingNo && letters(name) === letters(trackingNo) ? "" : name;
}

export const carrierKey = (raw: unknown): string => carrierName(raw == null ? "" : String(raw)).normalize("NFKC").replace(/\s/g, "").toLowerCase();

/**
 * 查件时的同一家：单号分不出是国内顺丰还是顺丰国际，两种写法当一家（v3.18.1 起，scripts/providers/carrierCodes.mjs 的 SAME 也是）。
 * 别的快递和 carrierKey 一样。只用来比，写着的名字不改。
 */
export const trackedCarrierKey = (raw: unknown): string => {
  const key = carrierKey(raw);
  return key === "顺丰国际" ? "顺丰速运" : key;
};

export type NameKind = "platform" | "carrier";

/**
 * 一批名字各自该写成什么：认得出的用统一写法；认不出、只差大小写和空格的，用这批里最多的那种
 * （一样多按字典序，结果固定）。
 */
export function nameLabels(kind: NameKind, raws: Iterable<string | null | undefined>): (raw: string | null | undefined) => string {
  const [nameOf, keyOf] = kind === "platform" ? [platformName, platformKey] : [carrierName, carrierKey];
  const seen = new Map<string, Map<string, number>>();
  for (const raw of raws) {
    const name = nameOf(raw);
    if (!name) continue;
    const key = keyOf(name);
    const m = seen.get(key) ?? new Map<string, number>();
    m.set(name, (m.get(name) ?? 0) + 1);
    seen.set(key, m);
  }
  const best = new Map([...seen].map(([key, m]) => [key, [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0]]));
  return (raw) => best.get(keyOf(raw)) ?? nameOf(raw);
}
