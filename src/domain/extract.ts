import { isPlausibleItemName } from "../lib/displayName.ts";
import { readArrivalDay, readOrderedDay, siteOfMerchant } from "./mailArrival.ts";
import { parsePasteHeuristic } from "../lib/pasteParse.ts";
import { normalizeTrackingNo } from "../lib/tracking.ts";
import { UPS_USPS_CARRIER, findUspsImpb, isUspsImpb } from "./uspsImpb.ts";
import {
  detectAmazonSite,
  findAmazonOrderNo,
  looksAmazon,
  mentionsSiteCurrency,
  siteFromHosts,
  type SiteSource,
} from "../../shared/domain/amazonSite.ts";
import { labeledItem } from "../../shared/domain/itemLabel.ts";
import { mailBody } from "../../shared/domain/mailBody.ts";
import { GERMAN_STATUS, germanItem, germanKind, germanParcel, isGermanText, tellsGermanParcel } from "../../shared/domain/mailGerman.ts";
import { cancelSubject, findQuantity, isCancelMail, isOrderConfirmation, isReturnMail, readMailLines, type MailLine } from "../../shared/domain/mailItems.ts";
import { isDeliveredMail } from "../../shared/domain/mailParcels.ts";
import { calmSubject, calmText } from "../../shared/domain/mailText.ts";
import { readMailMoney, type ParsedMoney } from "../../shared/domain/money.ts";
import { alsoUsual, isExchangeParcel } from "../../shared/domain/returnMail.ts";

export type MailExtractInput = {
  subject?: string | null;
  from?: string | null;
  bodyText?: string | null;
  /** HTML 邮件里链接的域名（去标签后正文看不到），空格分隔 */
  linkHosts?: string | null;
  /** 收信时间：没写年份的日期、「明天」「周四」按它推；不给就不推 */
  receivedAt?: Date | string | null;
  /** 手动粘贴的信：receivedAt 是粘贴那天，不是收信那天 */
  pasted?: boolean;
};

export type MailExtract = {
  platform?: string;
  /** 亚马逊站点是怎么判断出来的 */
  siteSource?: SiteSource;
  orderNo?: string;
  trackingNo?: string;
  carrier?: string;
  itemName?: string;
  quantity?: number;
  /** 正文里逐件列出的商品（名字、数量、标价）；没列就没有 */
  items?: MailLine[];
  amount?: number;
  currency?: string;
  statusHint?: string;
  orderedAt?: string;
  /** 邮件说的到货日 YYYY-MM-DD（走转运的是到转运仓那天）；拿不准就没有 */
  eta?: string;
  engine: "merchant" | "heuristic" | "merged";
  merchant?: "amazon_jp" | "amazon_de" | "amazon_uk" | "amazon_us" | "amazon_unknown" | "buyship" | "generic";
  warnings: string[];
};

type PartialExtract = Omit<MailExtract, "engine" | "warnings"> & {
  merchant?: MailExtract["merchant"];
};

const TBA = /\b(TBA[0-9]{10,})\b/i;
const ECMS = /\b(ESECMJ[0-9]+)\b/i;
const UPS = /\b(1Z[0-9A-Z]{16})\b/i;

type MailParts = { subject: string; from: string; linkHosts: string; body: string; full: string };

function blob(input: MailExtractInput): MailParts {
  const subject = calmSubject(input.subject);
  const from = calmSubject(input.from);
  const body = mailBody(input.bodyText, 20_000);
  const linkHosts = String(input.linkHosts || "").slice(0, 20_000);
  return { subject, from, linkHosts, body, full: [subject, from, body].join("\n") };
}

/** 这一单实付多少：信里有几个订单时按单号取，拿不准就没有。 */
function paidIn(mail: Pick<MailParts, "subject" | "body">, orderNo?: string): ParsedMoney | null {
  const read = readMailMoney(mail);
  return (read.get(orderNo ?? "") ?? (read.size === 1 ? [...read.values()][0] : undefined))?.paid ?? null;
}

const PRODUCT_CAPTURE = "{2,240}";

/** 商品名最长 320 个字（isPlausibleItemName），加上引号、省略号也到不了这么长。 */
const NAME_MAX = 1000;

// 结尾的引号、省略号：只从一串的开头试起，长文字也不慢
const QUOTES_END = /(?<!["“”」』'’«])["“”」』'’«]+$/;
const ELLIPSIS_END = /(?<![….…])[….…]{2,}$/u;
const DOTS_END = /(?<!\.)\.{2,}$/u;

function cleanCandidate(raw: string | undefined): string | undefined {
  if (!raw || raw.length > NAME_MAX) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^["“”「『'‘„»]+/, "")
    .replace(QUOTES_END, "")
    .replace(ELLIPSIS_END, "")
    .replace(DOTS_END, "")
    .trim();
  return isPlausibleItemName(cleaned) ? cleaned : undefined;
}

function looksTruncatedProduct(raw: string | undefined): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  return ELLIPSIS_END.test(s) || s.endsWith("…");
}

/** Prefer the longer / non-truncated product title (mail body over subject). */
export function preferFullerProductName(
  a?: string | null,
  b?: string | null,
): string | undefined {
  const rawA = String(a || "").trim().slice(0, NAME_MAX);
  const rawB = String(b || "").trim().slice(0, NAME_MAX);
  const ca = cleanCandidate(rawA) || (isPlausibleItemName(rawA) ? rawA : "");
  const cb = cleanCandidate(rawB) || (isPlausibleItemName(rawB) ? rawB : "");
  if (!ca && !cb) return undefined;
  if (!ca) return cb || undefined;
  if (!cb) return ca || undefined;

  const stem = (s: string) =>
    s.replace(/(?<![….])[….]+$/u, "").replace(/\s+/g, " ").trim();
  const sa = stem(ca);
  const sb = stem(cb);
  if (sb.startsWith(sa) && sb.length > sa.length) return cb;
  if (sa.startsWith(sb) && sa.length > sb.length) return ca;

  const score = (raw: string, cleaned: string) =>
    (looksTruncatedProduct(raw) ? -1000 : 0) + cleaned.length;
  return score(rawB, cb) >= score(rawA, ca) ? cb : ca;
}

/** Amazon shipment mails list products as `* Full Title` before 数量/Quantity. */
function amazonBodyBulletProducts(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split(/\n/)) {
    const m = line.match(/^\s*\*\s+(.*\S)\s*$/);
    if (!m?.[1]) continue;
    const hit = cleanCandidate(m[1]);
    if (hit) out.push(hit);
  }
  return out;
}

/** 正文里写明是商品名的：一句话中间的「商品」「item」不是（itemLabel.ts） */
const labelled = (body: string): string | undefined => cleanCandidate(labeledItem(body));

/** 标题里引号中间的名字。引号要成对：后面跟着的「和另外 1 件商品」不是名字；「Men’s」里的撇号不是引号 */
const QUOTED = new RegExp(["“([^”]#)”", "「([^」]#)」", "『([^』]#)』", '"([^"]#)"', "‘((?:[^’]|’(?=\\p{L}))#)’", "(?<!\\p{L})'((?:[^']|'(?=\\p{L}))#)'"].join("|").replaceAll("#", PRODUCT_CAPTURE), "u");

/** 标题里用引号写明的商品名 */
const quotedName = (subject: string): string | undefined => (germanKind(subject) && germanItem(subject)) || QUOTED.exec(subject)?.slice(1).find(Boolean) || undefined;

function quotedItem(subject: string, body: string): string | undefined {
  const fromSubject =
    quotedName(subject) ||
    subject.match(
      new RegExp(`已发货[:：]\\s*[「""'‘]?([^」""'’\\n]${PRODUCT_CAPTURE})`),
    )?.[1] ||
    subject.match(
      new RegExp(`已订购[:：]\\s*[「""'‘]?([^」""'’\\n]${PRODUCT_CAPTURE})`),
    )?.[1] ||
    subject.match(
      /(?:delivery attempted|Ordered|Shipped)(?:\s\d{1,3}\sitems?)?[:：]?\s*['‘"“]?([^'’"”\n]{2,240})/i,
    )?.[1];

  const candidates = [
    ...amazonBodyBulletProducts(body),
    labelled(body) || cleanCandidate(body.match(/「([^」]{2,200})」/)?.[1]),
    cleanCandidate(fromSubject),
  ].filter(Boolean) as string[];

  let best: string | undefined;
  for (const c of candidates) {
    best = preferFullerProductName(best, c) || best || c;
  }
  return best;
}

/** 和亚马逊有关的订单 / 发货邮件（站点另行判断）。 */
function isAmazonMail(input: MailParts): boolean {
  const all = [input.from, input.linkHosts, input.full].join("\n");
  const fromAmazon = /@[a-z0-9.-]*amazon\./i.test(input.from);
  if (!fromAmazon && !findAmazonOrderNo(input.full)) {
    // Buy&Ship 的通知里常带亚马逊字样和链接，发件人不是亚马逊就算转运通知。
    if (/buyandship|Buy\s*&\s*Ship/i.test(all)) return false;
    // 承运商通知会写「您在 Amazon 购买的…」，但链接没有一个指向亚马逊。
    const hosts = [
      ...String(input.linkHosts ?? "").split(/\s+/),
      ...Array.from(input.full.matchAll(/https?:\/\/([a-z0-9.-]+)/gi), (m) => m[1]!),
    ].filter(Boolean);
    if (hosts.length && !hosts.some((h) => /amazon|amzn|^a\.co$/i.test(h))) return false;
  }
  if (siteFromHosts(all) || /Ordered:|delivery attempted|Your Amazon/i.test(input.full)) return true;
  const shipping = /amazon|shipped|order|delivery|dispatch|注文|発送|出荷|已发货|已订购|订单|订单编号|配送/i;
  return looksAmazon(all) && shipping.test(input.full);
}

type Box = { trackingNo?: string; carrier?: string };
/** 德文的写法读不到单号，再用别的语言的写法读：标题是德文、正文不是的信。没有单号就不给承运商，免得多挂一个空包裹。 */
const germanBox = (subject: string, full: string, other: Box): Box => {
  const own = germanParcel(subject, full);
  const plain = other.trackingNo && (other.trackingNo.match(/\d/g) ?? []).length >= 6 && !/^\d{3}-\d{7}-\d{7}$/.test(other.trackingNo);
  const { trackingNo, carrier } = own.trackingNo || !plain || !tellsGermanParcel(subject) ? own : other;
  return { trackingNo: trackingNo && normalizeTrackingNo(trackingNo), carrier };
};

function extractAmazon(input: MailParts): PartialExtract | null {
  if (!isAmazonMail(input)) return null;
  const full = input.full;

  const orderNo =
    full.match(/(?:注文番号|订单编号)[:：\s（(]*([0-9]{3}-[0-9]{7}-[0-9]{7})/)?.[1] ||
    full.match(/Order\s*(?:#\s*)?(?::\s*)?([0-9]{3}-[0-9]{7}-[0-9]{7})/i)?.[1] ||
    findAmazonOrderNo(full);

  const site = detectAmazonSite({ from: input.from, linkHosts: input.linkHosts, text: full, orderNo });

  const labeled =
    full.match(/追跡番号[:：\s]*([A-Z0-9-]+)/i)?.[1] ||
    full.match(/运单号[:：\s]*([A-Z0-9-]+)/i)?.[1] ||
    full.match(/Tracking[:：\s#]*([A-Z0-9-]+)/i)?.[1];
  const impb = findUspsImpb(full)[0];
  // 「Tracking number: 9300 1000 …」: the label catches a word or the first
  // group only; the whole USPS barcode number wins then.
  const labeledWeak = !labeled || !/\d/.test(labeled) || Boolean(impb && impb.startsWith(labeled));
  const trackingNo =
    (labeledWeak ? undefined : labeled) ||
    full.match(ECMS)?.[1] ||
    full.match(UPS)?.[1] ||
    impb ||
    (labeled && /\d/.test(labeled) ? labeled : undefined) ||
    full.match(TBA)?.[1];

  const carrier =
    full.match(/(?:配送業者|承运商|Carrier|\bvia)[:：\s]*([A-Za-z\u4e00-\u9fff\u3040-\u30ff][^\n，。,.]{1,20})/i)?.[1]?.trim() ||
    (trackingNo && ECMS.test(trackingNo)
      ? "ECMS"
      : trackingNo && UPS.test(trackingNo)
        ? "UPS"
        : trackingNo && isUspsImpb(trackingNo)
          ? UPS_USPS_CARRIER
          : undefined);

  let statusHint: string | undefined;
  if (isDeliveredMail(input.subject) || /已签收|配達完了|\bDelivered\b/i.test(full)) statusHint = "已签收";
  else if (/已发货|発送|出荷|\bShipped\b|\bdispatched\b|Ordered:|配送途中|运输中/i.test(full)) statusHint = "运输中";
  else if (/已订购|ご注文の確認|订单确认|order confirmation|Your Amazon\.[a-z.]+ order/i.test(full)) statusHint = "待发货";
  else if (/已取消|cancell?ed/i.test(full)) statusHint = "已取消";

  const money = paidIn(input, orderNo);
  const currency = money?.currency ?? (site && mentionsSiteCurrency(full, site.site) ? site.currency : undefined);

  // 一封邮件里有几个订单时，分不清哪件是哪单的
  const oneOrder = new Set(full.match(/\b\d{3}-\d{7}-\d{7}\b/g) ?? []).size <= 1;
  const german = isGermanText(input.subject, input.body);
  const kind = german ? germanKind(input.subject) : null;
  const items = oneOrder ? readMailLines(input.body).flatMap((l) => (cleanCandidate(l.name) ? [{ ...l, name: cleanCandidate(l.name)! }] : [])) : [];

  return {
    // 站点判断不了就留空，交给核实队列，不猜。
    platform: site?.platform,
    siteSource: site?.source,
    orderNo: orderNo || undefined,
    ...(german ? germanBox(input.subject, full, { trackingNo, carrier }) : { trackingNo: trackingNo ? normalizeTrackingNo(trackingNo) : undefined, carrier }),
    itemName:
      quotedItem(input.subject, input.body) ||
      cleanCandidate(input.subject.match(/Ordered:\s*[「"']?([^」"'\n]{2,240})/i)?.[1]) ||
      labelled(input.subject),
    quantity: items[0]?.quantity ?? findQuantity(full),
    items: items.length ? items : undefined,
    amount: money?.amount,
    currency,
    statusHint: kind && kind !== "other" ? GERMAN_STATUS[kind] : statusHint,
    merchant: site ? (`amazon_${site.site}` as const) : "amazon_unknown",
  };
}

function extractBuyShip(
  input: MailParts,
): PartialExtract | null {
  const hasBuyShip =
    /Buy\s*&\s*Ship|BuyandShip|buyandship|集运|合箱|未申报货件|海外仓库|香港仓库|货件可进行集运|货件已到达/i.test(
      input.full,
    );
  const hasTba = TBA.test(input.full);
  if (!hasBuyShip && !hasTba) return null;
  if (hasTba && !hasBuyShip && /amazon/i.test(input.full)) return null;

  const trackingNo =
    input.full.match(/运单号[:：\s]*([A-Z0-9-]+)/i)?.[1] ||
    input.full.match(/运单[:：\s]*([A-Z0-9-]+)/i)?.[1] ||
    input.full.match(TBA)?.[1] ||
    input.subject.match(TBA)?.[1];

  let statusHint: string | undefined;
  if (/可进行集运|集运操作/i.test(input.full)) statusHint = "待集运";
  else if (/未申报/i.test(input.full)) statusHint = "待核实";
  else if (/到达|入库|海外仓库/i.test(input.full)) statusHint = "待集运";

  if (!hasBuyShip && !trackingNo) return null;

  return {
    platform: "Buy&Ship",
    trackingNo: trackingNo ? normalizeTrackingNo(trackingNo) : undefined,
    carrier: "Buy&Ship",
    statusHint,
    itemName: quotedItem(input.subject, input.body),
    merchant: "buyship",
  };
}

function fromHeuristic({ subject, body }: MailParts): PartialExtract {
  const parsed = parsePasteHeuristic([subject, calmText(body)].filter(Boolean).join("\n"));
  const c = parsed.candidates[0];
  if (!c) return {};
  // 粘贴识别的金额很宽（随便一个「EUR 5.90」都算），信里可能是押金、税费或退款，这里只认写明合计的
  const money = paidIn({ subject, body }, c.orderNo);
  return {
    platform: c.platform,
    orderNo: c.orderNo,
    trackingNo: c.trackingNo,
    carrier: c.carrier,
    itemName: cleanCandidate(c.itemName),
    quantity: c.quantity,
    amount: money?.amount,
    currency: money?.currency ?? c.currency,
    statusHint: c.statusHint,
    // 没写明是下单日期的（送达、付款的日期）不算
    orderedAt: c.fieldStatus.orderedAt === "ok" ? c.orderedAt : undefined,
    merchant: "generic",
  };
}

function prefer<T>(a: T | undefined, b: T | undefined): T | undefined {
  if (a !== undefined && a !== null && String(a) !== "") return a;
  return b;
}

/**
 * 退货、退款、换货的信：说的不是订单走到哪一步，里面的钱是退的，日子多半是退货期限，单号是寄回去的。
 * 商品只认逐件列出来的和写明的，正文里的半句话不算。换货寄来的、标题里还说了正常发货的，单号和到货日留着；
 * 信里没有订单号的，单号也留着：能不能对上看板里的包裹全靠它。
 */
function settleReturn(e: MailExtract, { subject, body }: Pick<MailParts, "subject" | "body">): MailExtract {
  const coming = isExchangeParcel(subject) || alsoUsual(subject);
  const named = cleanCandidate(quotedName(subject)) || labelled(body);
  const itemName = e.items ? (e.items.length === 1 ? preferFullerProductName(e.items[0]!.name, named) : named) : named;
  return {
    ...e,
    itemName,
    quantity: itemName ? e.quantity : undefined,
    amount: undefined,
    statusHint: undefined,
    ...(coming ? {} : { eta: undefined }),
    ...(coming || !e.orderNo ? {} : { trackingNo: undefined, carrier: undefined }),
  };
}

/**
 * 状态不能只看正文：取消信里有「发货前」「未发货」，退款信里有「已发货」，确认信里有「発送予定」，别的信里也常有「可以取消」。
 * 取消信的商品只认列出来的和标题里写的，正文里的半句话不算；只说取消了一部分、没说哪样的，不当取消。
 */
function settle(e: MailExtract, { subject, body }: MailParts): MailExtract {
  if (!subject.trim()) return e;
  if (!isCancelMail(subject)) {
    const moving = e.statusHint === "运输中" || e.statusHint === "已签收";
    if (isReturnMail(subject)) return settleReturn(e, { subject, body });
    if (e.statusHint === "已取消") return { ...e, statusHint: undefined };
    return moving && isOrderConfirmation(subject) ? { ...e, statusHint: "待发货" } : e;
  }
  const said = cancelSubject(subject);
  const title = cleanCandidate(said.name);
  const bullets = amazonBodyBulletProducts(body);
  const items = e.items ?? (bullets.length ? bullets.map((name) => ({ name, quantity: 1 })) : undefined);
  return {
    ...e,
    items,
    itemName: items?.length === 1 ? preferFullerProductName(items[0]!.name, title) : title,
    quantity: items?.length === 1 ? items[0]!.quantity : undefined,
    eta: undefined,
    statusHint: items || !said.partly ? "已取消" : undefined,
  };
}

/** 几百上千处像日期的字，不是到货通知；逐个比对又很慢，不读了。 */
const DATE_LIKE = /\d ?[-/.月]|[日周曜]|星期|day|tag|tomorrow|morgen|heute|mittwoch|明天|今天/gi;
const DATES_MAX = 800;

/**
 * Merchant-first mail extractor (P2-3).
 * Never invents keys — empty fields stay empty; caller may send to review.
 *
 * `linesOnly`：只要订单号、运单号和商品（回头核对几千封旧信时用）。亚马逊的信这几样都认出来了，
 * 就不再跑粘贴识别、不找到货日，省掉一大半时间；别的信照旧全跑。
 */
export function extractMail(input: MailExtractInput, linesOnly = false): MailExtract {
  const parts = blob(input);
  const warnings: string[] = [];

  const merchant = extractAmazon(parts) || extractBuyShip(parts);
  // 确认信本来就没有运单号；别的信没认出运单号时，粘贴识别认得的写法更多，还要再试
  if (linesOnly && merchant?.orderNo && merchant.merchant !== "buyship" && (merchant.trackingNo || isOrderConfirmation(parts.subject)))
    return { ...merchant, engine: "merchant", warnings };
  const heuristic = fromHeuristic(parts);

  const crowded = (parts.body.match(DATE_LIKE)?.length ?? 0) > DATES_MAX;
  const dated = { subject: parts.subject, body: calmText(parts.body), receivedAt: input.receivedAt, pasted: input.pasted, site: siteOfMerchant(merchant?.merchant) };
  const eta = crowded ? undefined : readArrivalDay(dated);
  if (!merchant?.orderedAt && !heuristic.orderedAt && !crowded) heuristic.orderedAt = readOrderedDay(dated);

  const bodyBullet = amazonBodyBulletProducts(parts.body)[0];

  if (!merchant) {
    if (!heuristic.orderNo && !heuristic.trackingNo) {
      warnings.push("未能抽出订单号或运单号");
    }
    if (
      !heuristic.platform &&
      heuristic.trackingNo &&
      TBA.test(heuristic.trackingNo)
    ) {
      heuristic.platform = "Buy&Ship";
      heuristic.carrier = heuristic.carrier || "Buy&Ship";
    }
    return settle({
      ...heuristic,
      eta,
      itemName: preferFullerProductName(heuristic.itemName, bodyBullet),
      engine: "heuristic",
      warnings,
    }, parts);
  }

  const isAmazon = merchant.merchant?.startsWith("amazon");
  // 粘贴识别认不得德文：会把「Trackinginformationen」当成单号、照号码把 DHL 猜成别家，它读的单号、快递和状态都不要
  const own = isAmazon && isGermanText(parts.subject, parts.body);
  if (merchant.merchant === "amazon_unknown") warnings.push("亚马逊站点判断不了，请手动选");
  const merged: MailExtract = {
    // 亚马逊的站点只认四站识别的结果
    platform: isAmazon ? merchant.platform : prefer(merchant.platform, heuristic.platform),
    siteSource: merchant.siteSource,
    orderNo: prefer(merchant.orderNo, heuristic.orderNo),
    trackingNo: prefer(merchant.trackingNo, own ? undefined : heuristic.trackingNo),
    carrier: prefer(merchant.carrier, own ? undefined : heuristic.carrier),
    itemName: preferFullerProductName(
      preferFullerProductName(merchant.itemName, heuristic.itemName),
      bodyBullet,
    ),
    quantity: prefer(merchant.quantity, heuristic.quantity),
    items: merchant.items,
    // 转运商信里的钱是运费，不是货款
    amount: isAmazon ? merchant.amount : undefined,
    currency: prefer(merchant.currency, heuristic.currency),
    statusHint: prefer(merchant.statusHint, own ? undefined : heuristic.statusHint),
    orderedAt: prefer(merchant.orderedAt, heuristic.orderedAt),
    eta,
    engine:
      heuristic.orderNo || heuristic.trackingNo ? "merged" : "merchant",
    merchant: merchant.merchant,
    warnings,
  };

  if (!merged.orderNo && !merged.trackingNo) {
    warnings.push("商家模板未抽出订单号/运单号，已保留商品名等线索");
  }
  return settle(merged, parts);
}

export function extractHasKeys(extract: MailExtract): boolean {
  return Boolean(extract.orderNo || extract.trackingNo);
}
