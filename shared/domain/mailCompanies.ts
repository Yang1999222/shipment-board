/**
 * 发信的是哪家、用的是不是它自己的域名。
 *
 * domains 只写有把握的：漏写一个，只是多提醒一句「先问客服」；写错一个，会把假信当成真的。
 * 发件地址本身也能伪造，所以对得上也不写「可信」，只在对不上时提醒。
 */
import { foldHan } from "./hanFold.ts";

export type MailCompany = { name: string; kind: "forwarder" | "carrier" | "customs" | "shop"; re: RegExp | null; domains: string[] };

export const MAIL_COMPANIES: readonly MailCompany[] = [
  { name: "MyUS", kind: "forwarder", re: /\bMyUS\b/i, domains: ["myus.com"] },
  { name: "Buy&Ship", kind: "forwarder", re: /buy\s?(?:&|and)\s?ship|易购集运/i, domains: ["buyandship.today", "buyandship.cn"] },
  { name: "JChere", kind: "forwarder", re: /\bjchere\b|日本代购网/i, domains: ["jchere.com"] },
  { name: "tenso", kind: "forwarder", re: /\btenso\b/i, domains: ["tenso.com"] },
  { name: "Buyee", kind: "forwarder", re: /\bbuyee\b/i, domains: ["buyee.jp"] },
  { name: "ZenMarket", kind: "forwarder", re: /\bzenmarket\b/i, domains: ["zenmarket.jp"] },
  { name: "Shipito", kind: "forwarder", re: /\bshipito\b/i, domains: ["shipito.com"] },
  { name: "Stackry", kind: "forwarder", re: /\bstackry\b/i, domains: ["stackry.com"] },
  { name: "Planet Express", kind: "forwarder", re: /\bplanet\s?express\b/i, domains: ["planetexpress.com"] },
  { name: "转运四方", kind: "forwarder", re: /转运四方|\btransrush\b/i, domains: ["transrush.com"] },
  { name: "DHL", kind: "carrier", re: /\bDHL\b/i, domains: ["dhl.com", "dhl.de"] },
  { name: "FedEx", kind: "carrier", re: /\bfedex\b|联邦快递/i, domains: ["fedex.com"] },
  { name: "UPS", kind: "carrier", re: /\bUPS\b/, domains: ["ups.com"] },
  { name: "USPS", kind: "carrier", re: /\bUSPS\b/i, domains: ["usps.com", "usps.gov"] },
  { name: "ECMS", kind: "carrier", re: /\bECMS\b|易客满/i, domains: ["ecmsglobal.com"] },
  { name: "顺丰速运", kind: "carrier", re: /顺丰|\bSF[ -]?Express\b/i, domains: ["sf-express.com"] },
  { name: "EMS", kind: "carrier", re: /\bEMS\b/, domains: ["ems.com.cn"] },
  { name: "日本邮政", kind: "carrier", re: /日本郵便|日本邮政|\bJapan Post\b/i, domains: ["japanpost.jp"] },
  { name: "黑猫（Yamato）", kind: "carrier", re: /ヤマト運輸|クロネコヤマト|\byamato transport\b/i, domains: ["kuronekoyamato.co.jp"] },
  { name: "佐川急便", kind: "carrier", re: /佐川急便|\bsagawa\b/i, domains: ["sagawa-exp.co.jp"] },
  { name: "Royal Mail", kind: "carrier", re: /\broyal mail\b/i, domains: ["royalmail.com"] },
  { name: "DPD", kind: "carrier", re: /\bDPD\b/, domains: ["dpd.com", "dpd.de", "dpd.co.uk", "dpd.cn"] },
  // 哪家的信里都会提到海关，所以只按域名认
  { name: "中国海关", kind: "customs", re: null, domains: ["customs.gov.cn"] },
  { name: "日本海关", kind: "customs", re: null, domains: ["customs.go.jp"] },
  { name: "德国海关", kind: "customs", re: null, domains: ["zoll.de"] },
  { name: "英国海关", kind: "customs", re: null, domains: ["hmrc.gov.uk"] },
  { name: "亚马逊", kind: "shop", re: /\bamazon\b|亚马逊|アマゾン/i, domains: ["amazon.co.jp", "amazon.de", "amazon.co.uk", "amazon.com"] },
];

/** 看不懂的字母（形似的外文字母）写成 xn-- 开头的，一眼能看出不对 */
function plainDomain(raw: string): string | null {
  const text = raw.trim().replace(/\.+$/, "");
  if (!/^[^\s/@:?#\\%[\]]{1,253}$/.test(text) || !text.includes(".")) return null;
  try {
    return new URL(`http://${text}`).hostname || null;
  } catch {
    return null;
  }
}

/** 发件人写的所有地址，都是小写。名字里也能塞一个像真的地址，所以引号里的去掉，剩下的有几个算几个。 */
export function senderAddresses(sender: string | null | undefined): { address: string; domain: string }[] {
  const text = String(sender ?? "").slice(-1000).normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/"[^"]*"/g, " ");
  const angle = [...text.matchAll(/<([^<>]*)>/g)].map((m) => m[1]!);
  return (angle.length ? angle : text.split(/[\s,;]+/)).flatMap((a) => {
    const at = a.lastIndexOf("@");
    const domain = at < 0 ? null : plainDomain(a.slice(at + 1));
    return domain ? [{ address: `${a.slice(0, at).trim().toLowerCase()}@${domain}`, domain }] : [];
  });
}
export const senderDomains = (sender: string | null | undefined): string[] => [...new Set(senderAddresses(sender).map((a) => a.domain))];

const owns = (c: MailCompany, domain: string) => c.domains.some((d) => domain === d || domain.endsWith(`.${d}`));
/** 这个域名是哪家快递自己的；不是哪家快递的，或者没登记，返回 null */
export const carrierOfDomain = (domain: string): string | null => MAIL_COMPANIES.find((c) => c.kind === "carrier" && owns(c, domain))?.name ?? null;

export type MailFrom = {
  company: string | null;
  kind: MailCompany["kind"] | null;
  /** 不是这家自己的域名。空着又没有 unknown，就是对得上 */
  strange: string[];
  /** 没记下发件人 */
  unknown: boolean;
};

/**
 * 发件域名就是哪家的，算那家的；但信里写着是替哪个转运商办的，算转运商的（快递代发），发件域名照样提醒。
 * 正文里提到的快递可能好几家，只有一家才认。没记下发件人、标题只提到店家的（「您在某店买的包裹」），也照正文里这家快递。
 */
export function mailFrom(mail: { sender?: string | null; subject: string; body: string }): MailFrom {
  const domains = senderDomains(mail.sender);
  const own = domains.length ? MAIL_COMPANIES.find((c) => domains.every((d) => owns(c, d))) : undefined;
  // 中文名按简体写，日文名照原样写，两样都看
  const both = (s: string) => `${s}\n${foldHan(s)}`;
  const head = both(`${String(mail.sender ?? "").slice(0, 300)}\n${mail.subject}`);
  const body = both(mail.body);
  const named = (kind: MailCompany["kind"], text: string) => MAIL_COMPANIES.filter((c) => c.kind === kind && c.re?.test(text));
  const carriers = named("carrier", body);
  const only = carriers.length === 1 ? carriers[0] : undefined;
  const company =
    (own?.kind === "forwarder" || own?.kind === "shop" ? own : undefined) ??
    named("forwarder", head)[0] ?? named("forwarder", body)[0] ??
    own ?? named("carrier", head)[0] ?? (domains.length ? undefined : only) ?? named("shop", head)[0] ?? only;
  return { company: company?.name ?? null, kind: company?.kind ?? null, strange: domains.filter((d) => !company || !owns(company, d)), unknown: !domains.length };
}
