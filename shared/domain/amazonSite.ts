/**
 * 亚马逊四站识别（v3 P1，需求 R1.1）。
 *
 * 依次看：发件人域名 → 正文里的链接 / 域名 → 订单号格式 → 币种。
 * 判断不了返回 null，由调用方送去待核实，**不默认归到美亚**。
 * 调用方要先确认内容和亚马逊有关（域名、「亚马逊」字样或亚马逊格式的订单号），
 * 再用币种兜底，否则任何带 € 的邮件都会变成德亚。
 */
export type AmazonSite = "jp" | "de" | "uk" | "us";

/** 站点是怎么判断出来的；manual = 用户改过，之后不再自动改。 */
export type SiteSource = "mail_domain" | "link_domain" | "order_no" | "currency" | "language" | "manual";

export type AmazonSiteInfo = {
  site: AmazonSite;
  platform: string;
  currency: string;
  /** 页面上的短名 */
  label: string;
  host: string;
};

export const AMAZON_SITES: Record<AmazonSite, AmazonSiteInfo> = {
  jp: { site: "jp", platform: "Amazon.co.jp", currency: "JPY", label: "日亚", host: "amazon.co.jp" },
  de: { site: "de", platform: "Amazon.de", currency: "EUR", label: "德亚", host: "amazon.de" },
  uk: { site: "uk", platform: "Amazon.co.uk", currency: "GBP", label: "英亚", host: "amazon.co.uk" },
  us: { site: "us", platform: "Amazon.com", currency: "USD", label: "美亚", host: "amazon.com" },
};

export const AMAZON_SITE_LIST: AmazonSiteInfo[] = [AMAZON_SITES.jp, AMAZON_SITES.de, AMAZON_SITES.uk, AMAZON_SITES.us];

export const SITE_SOURCE_LABEL: Record<SiteSource, string> = {
  mail_domain: "发件人域名",
  link_domain: "邮件里的链接",
  order_no: "订单号格式",
  currency: "币种",
  language: "邮件语言",
  manual: "手动选择",
};

export type SiteDetection = AmazonSiteInfo & { source: SiteSource };

const SITE_BY_TLD: Record<string, AmazonSite> = { "co.jp": "jp", de: "de", "co.uk": "uk", com: "us" };

/** amazon.com.au / amazon.dev 这类不算四站里的任何一个。 */
const AMAZON_HOST = /(?<![a-z0-9-])amazon\.(co\.jp|co\.uk|de|com)(?![a-z0-9-])(?!\.[a-z])/gi;
const AMAZON_ORDER_NO = /(?<![\d-])\d{3}-\d{7}-\d{7}(?![\d-])/;
const AMAZON_WORD = /amazon|亚马逊|亞馬遜|アマゾン/i;
const JA_OR_ZH_AMAZON = /亚马逊|亞馬遜|アマゾン|ご注文|注文番号|お届け予定|発送のお知らせ/;

export function isAmazonOrderNo(orderNo: string | null | undefined): boolean {
  return /^\d{3}-\d{7}-\d{7}$/.test(String(orderNo ?? "").trim());
}

/** 文本里第一个亚马逊格式（3-7-7）的订单号。 */
export function findAmazonOrderNo(text: string): string | undefined {
  return text.match(AMAZON_ORDER_NO)?.[0];
}

export function looksAmazon(text: string): boolean {
  return AMAZON_WORD.test(text) || AMAZON_ORDER_NO.test(text);
}

/**
 * 订单号开头三位 → 站点。
 * 日 248/249/250/503；英 202–206、026；德 302–306、028；美 111–114。
 * 171、402–408 是法 / 意 / 西站，701/702 是加拿大站，不在四站里，返回 null。
 */
export function siteFromOrderNo(orderNo: string | null | undefined): AmazonSite | null {
  if (!isAmazonOrderNo(orderNo)) return null;
  const p = String(orderNo).trim().slice(0, 3);
  if (/^(248|249|250|503)$/.test(p)) return "jp";
  if (/^(20[2-6]|026)$/.test(p)) return "uk";
  if (/^(30[2-6]|028)$/.test(p)) return "de";
  if (/^11[1-4]$/.test(p)) return "us";
  return null;
}

/** 出现次数最多的站点；并列说明看不准，返回 null。 */
function majority(counts: Map<AmazonSite, number>): AmazonSite | null {
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!sorted[0]) return null;
  if (sorted[1] && sorted[1][1] === sorted[0][1]) return null;
  return sorted[0][0];
}

export function siteFromHosts(text: string | null | undefined): AmazonSite | null {
  const counts = new Map<AmazonSite, number>();
  for (const m of String(text ?? "").matchAll(AMAZON_HOST)) {
    const site = SITE_BY_TLD[m[1]!.toLowerCase()]!;
    counts.set(site, (counts.get(site) ?? 0) + 1);
  }
  return majority(counts);
}

const CURRENCY_MARKS: [AmazonSite, RegExp][] = [
  ["jp", /JPY|JP¥|[¥￥]\s*\d|\d\s*円/gi],
  ["de", /\bEUR\b|€/gi],
  ["uk", /\bGBP\b|£/gi],
  ["us", /\bUSD\b|US\$|(?<![A-Z])\$\s*\d/gi],
];

export function siteFromCurrency(currencyOrText: string | null | undefined): AmazonSite | null {
  const text = String(currencyOrText ?? "");
  const counts = new Map<AmazonSite, number>();
  for (const [site, re] of CURRENCY_MARKS) {
    const n = [...text.matchAll(re)].length;
    if (n) counts.set(site, n);
  }
  return majority(counts);
}

/** 正文里有没有这个站的币种标记（用来决定没有金额时要不要填币种）。 */
export function mentionsSiteCurrency(text: string, site: AmazonSite): boolean {
  const re = CURRENCY_MARKS.find(([s]) => s === site)![1];
  return new RegExp(re.source, "i").test(text);
}

const PLATFORM_ALIASES: [AmazonSite, RegExp][] = [
  ["jp", /^(amazon\.co\.jp|amazon\s*(jp|japan|日本)|日亚|亚马逊日本|日本亚马逊|アマゾン)$/i],
  ["de", /^(amazon\.de|amazon\s*(de|germany|德国)|德亚|亚马逊德国|德国亚马逊)$/i],
  ["uk", /^(amazon\.co\.uk|amazon\s*(uk|英国)|英亚|亚马逊英国|英国亚马逊)$/i],
  ["us", /^(amazon\.com|amazon\s*(us|usa|美国)|美亚|亚马逊美国|美国亚马逊)$/i],
];

/** 平台名（含各种写法）→ 站点；不是亚马逊四站返回 null。 */
export function siteFromPlatform(platform: string | null | undefined): AmazonSite | null {
  const p = String(platform ?? "").trim();
  for (const [site, re] of PLATFORM_ALIASES) if (re.test(p)) return site;
  return null;
}

export type DetectSiteInput = {
  /** 发件人，如 `"Amazon.de" <versandbestaetigung@amazon.de>` */
  from?: string | null;
  /** HTML 邮件里链接的域名（去标签后正文里看不到），空格分隔 */
  linkHosts?: string | null;
  text?: string | null;
  orderNo?: string | null;
  currency?: string | null;
};

export function detectAmazonSite(input: DetectSiteInput): SiteDetection | null {
  const text = String(input.text ?? "");
  // 只看 @ 后面的域名：显示名谁都能写。
  const sender = (String(input.from ?? "").match(/@[a-z0-9.-]+/gi) ?? []).join(" ").replace(/@/g, " ");
  const steps: [SiteSource, () => AmazonSite | null][] = [
    ["mail_domain", () => siteFromHosts(sender)],
    ["link_domain", () => siteFromHosts(input.linkHosts) ?? siteFromHosts(text)],
    ["order_no", () => siteFromOrderNo(input.orderNo) ?? siteFromOrderNo(findAmazonOrderNo(text))],
    ["currency", () => siteFromCurrency(input.currency) ?? siteFromCurrency(text)],
    // 用户只有日亚发中文 / 日文邮件（德、英站没有这两种语言）。
    ["language", () => (JA_OR_ZH_AMAZON.test(text) ? "jp" : null)],
  ];
  for (const [source, find] of steps) {
    const site = find();
    if (site) return { ...AMAZON_SITES[site], source };
  }
  return null;
}
