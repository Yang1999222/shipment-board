import { isPlausibleItemName } from "../lib/displayName.ts";
import { parsePasteHeuristic } from "../lib/pasteParse.ts";
import { normalizeTrackingNo } from "../lib/tracking.ts";
import { UPS_USPS_CARRIER, findUspsImpb, isUspsImpb } from "./uspsImpb.ts";

export type MailExtractInput = {
  subject?: string | null;
  from?: string | null;
  bodyText?: string | null;
};

export type MailExtract = {
  platform?: string;
  orderNo?: string;
  trackingNo?: string;
  carrier?: string;
  itemName?: string;
  quantity?: number;
  amount?: number;
  currency?: string;
  statusHint?: string;
  orderedAt?: string;
  eta?: string;
  engine: "merchant" | "heuristic" | "merged";
  merchant?: "amazon_jp" | "amazon_us" | "buyship" | "generic";
  warnings: string[];
};

type PartialExtract = Omit<MailExtract, "engine" | "warnings"> & {
  merchant?: MailExtract["merchant"];
};

const AMAZON_JP_ORDER = /\b((?:250|249|248)-[0-9]{7}-[0-9]{7})\b/;
const AMAZON_US_ORDER = /\b(1[0-9]{2}-[0-9]{7}-[0-9]{7})\b/;
/** Amazon EU / .de style order ids (e.g. 305-…). */
const AMAZON_EU_ORDER = /\b(3[0-9]{2}-[0-9]{7}-[0-9]{7})\b/;
const AMAZON_ANY_ORDER = /\b([0-9]{3}-[0-9]{7}-[0-9]{7})\b/;
const TBA = /\b(TBA[0-9]{10,})\b/i;
const ECMS = /\b(ESECMJ[0-9]+)\b/i;
const UPS = /\b(1Z[0-9A-Z]{16})\b/i;

function blob(input: MailExtractInput): {
  subject: string;
  from: string;
  body: string;
  full: string;
} {
  const subject = String(input.subject || "");
  const from = String(input.from || "");
  const body = String(input.bodyText || "").slice(0, 20_000);
  return { subject, from, body, full: [subject, from, body].join("\n") };
}

const PRODUCT_CAPTURE = "{2,240}";

function cleanCandidate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^["“”「『'‘]+|["“”」』'’]+$/g, "")
    .replace(/[….…]{2,}$/u, "")
    .replace(/\.{2,}$/u, "")
    .trim();
  return isPlausibleItemName(cleaned) ? cleaned : undefined;
}

function looksTruncatedProduct(raw: string | undefined): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  return /[….…]{2,}$/u.test(s) || /\.{3,}$/.test(s) || /…$/.test(s);
}

/** Prefer the longer / non-truncated product title (mail body over subject). */
export function preferFullerProductName(
  a?: string | null,
  b?: string | null,
): string | undefined {
  const rawA = String(a || "").trim();
  const rawB = String(b || "").trim();
  const ca = cleanCandidate(rawA) || (isPlausibleItemName(rawA) ? rawA : "");
  const cb = cleanCandidate(rawB) || (isPlausibleItemName(rawB) ? rawB : "");
  if (!ca && !cb) return undefined;
  if (!ca) return cb || undefined;
  if (!cb) return ca || undefined;

  const stem = (s: string) =>
    s.replace(/[….]+$/u, "").replace(/\s+/g, " ").trim();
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
    const m = line.match(/^\s*\*\s+(.+?)\s*$/);
    if (!m?.[1]) continue;
    const hit = cleanCandidate(m[1]);
    if (hit) out.push(hit);
  }
  return out;
}

function quotedItem(subject: string, body: string): string | undefined {
  const fromSubject =
    subject.match(new RegExp(`[「""『'‘]([^」""』'’]${PRODUCT_CAPTURE})[」""』'’]`))?.[1] ||
    subject.match(
      new RegExp(`已发货[:：]\\s*[「""'‘]?([^」""'’\\n]${PRODUCT_CAPTURE})`),
    )?.[1] ||
    subject.match(
      new RegExp(`已订购[:：]\\s*[「""'‘]?([^」""'’\\n]${PRODUCT_CAPTURE})`),
    )?.[1] ||
    subject.match(
      /(?:delivery attempted|Ordered|Shipped)[:：]?\s*['‘"“]?([^'’"”\n]{2,240})/i,
    )?.[1];

  // Prefer labeled product fields; reject email-body prose that starts mid-sentence
  const labeled =
    body.match(
      new RegExp(`(?:商品|Item|品名)[:：\\s]*([^\\n×]${PRODUCT_CAPTURE})`, "i"),
    )?.[1] || body.match(/「([^」]{2,200})」/)?.[1];

  const candidates = [
    ...amazonBodyBulletProducts(body),
    cleanCandidate(labeled),
    cleanCandidate(fromSubject),
  ].filter(Boolean) as string[];

  let best: string | undefined;
  for (const c of candidates) {
    best = preferFullerProductName(best, c) || best || c;
  }
  return best;
}

function extractAmazonJp(
  input: ReturnType<typeof blob>,
): PartialExtract | null {
  const hasJpOrder = AMAZON_JP_ORDER.test(input.full);
  const hasJpSignals =
    /amazon\.co\.jp|アマゾン|亚马逊|注文番号|ご注文|発送|已发货|已订购|订单编号/i.test(
      input.full,
    );
  if (!hasJpOrder && !hasJpSignals) return null;
  if (
    /amazon\.com/i.test(input.full) &&
    AMAZON_US_ORDER.test(input.full) &&
    !hasJpOrder
  ) {
    return null;
  }

  const orderNo =
    input.full.match(
      /注文番号[:：\s（(]*([0-9]{3}-[0-9]{7}-[0-9]{7})/,
    )?.[1] ||
    input.full.match(/订单编号[:：\s]*([0-9]{3}-[0-9]{7}-[0-9]{7})/)?.[1] ||
    input.full.match(AMAZON_JP_ORDER)?.[1];

  const trackingNo =
    input.full.match(/追跡番号[:：\s]*([A-Z0-9-]+)/i)?.[1] ||
    input.full.match(ECMS)?.[1] ||
    input.full.match(/运单号[:：\s]*([A-Z0-9-]+)/i)?.[1];

  const carrier =
    input.full
      .match(/(?:配送業者|承运商|Carrier)[:：\s]*([^\n，。]{2,20})/i)?.[1]
      ?.trim() ||
    (trackingNo && ECMS.test(trackingNo) ? "ECMS" : undefined);

  let statusHint: string | undefined;
  if (/已签收|配達完了|Delivered/i.test(input.full)) statusHint = "已签收";
  else if (/已发货|発送|出荷|Shipped|配送途中|运输中/i.test(input.full))
    statusHint = "运输中";
  else if (/已订购|ご注文の確認|订单确认/i.test(input.full))
    statusHint = "待发货";
  else if (/已取消|canceled/i.test(input.full)) statusHint = "已取消";

  const amountMatch = input.full.match(
    /(?:合計|合计|Total)[:：\s]*JPY\s*([0-9]+(?:\.[0-9]+)?)/i,
  );
  const qtyMatch = input.full.match(/[×x]\s*([0-9]{1,3})/i);

  return {
    platform: "Amazon.co.jp",
    orderNo: orderNo || undefined,
    trackingNo: trackingNo ? normalizeTrackingNo(trackingNo) : undefined,
    carrier,
    itemName: quotedItem(input.subject, input.body),
    quantity: qtyMatch ? Number(qtyMatch[1]) : undefined,
    amount: amountMatch ? Number(amountMatch[1]) : undefined,
    currency: amountMatch
      ? "JPY"
      : /JPY|円/.test(input.full)
        ? "JPY"
        : undefined,
    statusHint,
    merchant: "amazon_jp",
  };
}

function extractAmazonUs(
  input: ReturnType<typeof blob>,
): PartialExtract | null {
  const hit =
    /amazon\.com|amazon\.de|Your Amazon\.com order|Ordered:|delivery attempted/i.test(
      input.full,
    ) ||
    ((AMAZON_US_ORDER.test(input.full) || AMAZON_EU_ORDER.test(input.full)) &&
      /amazon|shipped|order #|delivery attempted/i.test(input.full));
  if (!hit) return null;
  if (
    AMAZON_JP_ORDER.test(input.full) &&
    /amazon\.co\.jp|アマゾン|亚马逊/i.test(input.full)
  ) {
    return null;
  }

  const orderNo =
    input.full.match(/Order\s*#?\s*([0-9]{3}-[0-9]{7}-[0-9]{7})/i)?.[1] ||
    input.full.match(
      /Your Amazon\.com order\s+([0-9]{3}-[0-9]{7}-[0-9]{7})/i,
    )?.[1] ||
    input.full.match(AMAZON_US_ORDER)?.[1] ||
    input.full.match(AMAZON_EU_ORDER)?.[1] ||
    input.full.match(AMAZON_ANY_ORDER)?.[1];

  const labeled = input.full.match(/Tracking[:：\s#]*([A-Z0-9-]+)/i)?.[1];
  const impb = findUspsImpb(input.full)[0];
  // 「Tracking number: 9300 1000 …」: the label catches a word or the first
  // group only; the whole USPS barcode number wins then.
  const labeledWeak = !labeled || !/\d/.test(labeled) || Boolean(impb && impb.startsWith(labeled));
  const trackingNo =
    (labeledWeak ? undefined : labeled) ||
    input.full.match(UPS)?.[1] ||
    impb ||
    labeled ||
    input.full.match(TBA)?.[1];

  const carrier =
    input.full
      .match(/(?:via|Carrier)[:：\s]*([A-Za-z][A-Za-z0-9 &]{1,20})/i)?.[1]
      ?.trim() ||
    (trackingNo && UPS.test(trackingNo) ? "UPS" : trackingNo && isUspsImpb(trackingNo) ? UPS_USPS_CARRIER : undefined);

  let statusHint: string | undefined;
  if (/Delivered/i.test(input.full)) statusHint = "已签收";
  else if (/Shipped|has shipped|Ordered:/i.test(input.full))
    statusHint = "运输中";
  else if (/order confirmation|Your Amazon\.com order/i.test(input.full))
    statusHint = "待发货";
  else if (/canceled|cancelled/i.test(input.full)) statusHint = "已取消";

  const amountMatch = input.full.match(
    /(?:Total|合计)[:：\s]*USD\s*([0-9]+(?:\.[0-9]+)?)/i,
  );

  return {
    platform: "Amazon.com",
    orderNo: orderNo || undefined,
    trackingNo: trackingNo ? normalizeTrackingNo(trackingNo) : undefined,
    carrier,
    itemName:
      quotedItem(input.subject, input.body) ||
      cleanCandidate(
        input.subject.match(/Ordered:\s*[「"']?([^」"'\n]{2,240})/i)?.[1],
      ) ||
      cleanCandidate(
        input.full.match(/Item[:：\s]*([^\n]{2,240})/i)?.[1],
      ),
    amount: amountMatch ? Number(amountMatch[1]) : undefined,
    currency: amountMatch || /USD|\$/.test(input.full) ? "USD" : undefined,
    statusHint,
    merchant: "amazon_us",
  };
}

function extractBuyShip(
  input: ReturnType<typeof blob>,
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

function fromHeuristic(input: MailExtractInput): PartialExtract {
  const parsed = parsePasteHeuristic(
    [input.subject, String(input.bodyText || "").slice(0, 20_000)].filter(Boolean).join("\n"),
  );
  const c = parsed.candidates[0];
  if (!c) return {};
  return {
    platform: c.platform,
    orderNo: c.orderNo,
    trackingNo: c.trackingNo,
    carrier: c.carrier,
    itemName: cleanCandidate(c.itemName),
    quantity: c.quantity,
    amount: c.amount,
    currency: c.currency,
    statusHint: c.statusHint,
    orderedAt: c.orderedAt,
    eta: c.eta,
    merchant: "generic",
  };
}

function prefer<T>(a: T | undefined, b: T | undefined): T | undefined {
  if (a !== undefined && a !== null && String(a) !== "") return a;
  return b;
}

/**
 * Merchant-first mail extractor (P2-3).
 * Never invents keys — empty fields stay empty; caller may send to review.
 */
export function extractMail(input: MailExtractInput): MailExtract {
  const parts = blob(input);
  const warnings: string[] = [];

  const merchant =
    extractAmazonJp(parts) || extractAmazonUs(parts) || extractBuyShip(parts);
  const heuristic = fromHeuristic(input);

  const bodyBullet = amazonBodyBulletProducts(parts.body)[0];

  if (!merchant) {
    if (!heuristic.orderNo && !heuristic.trackingNo) {
      warnings.push("未能抽出订单号或运单号");
    }
    if (
      !heuristic.platform &&
      heuristic.orderNo &&
      AMAZON_JP_ORDER.test(heuristic.orderNo)
    ) {
      heuristic.platform = "Amazon.co.jp";
    }
    if (
      !heuristic.platform &&
      heuristic.orderNo &&
      AMAZON_US_ORDER.test(heuristic.orderNo)
    ) {
      heuristic.platform = "Amazon.com";
    }
    if (
      !heuristic.platform &&
      heuristic.orderNo &&
      AMAZON_EU_ORDER.test(heuristic.orderNo)
    ) {
      heuristic.platform = "Amazon.com";
    }
    if (
      !heuristic.platform &&
      heuristic.trackingNo &&
      TBA.test(heuristic.trackingNo)
    ) {
      heuristic.platform = "Buy&Ship";
      heuristic.carrier = heuristic.carrier || "Buy&Ship";
    }
    return {
      ...heuristic,
      itemName: preferFullerProductName(heuristic.itemName, bodyBullet),
      engine: "heuristic",
      warnings,
    };
  }

  const merged: MailExtract = {
    platform: prefer(merchant.platform, heuristic.platform),
    orderNo: prefer(merchant.orderNo, heuristic.orderNo),
    trackingNo: prefer(merchant.trackingNo, heuristic.trackingNo),
    carrier: prefer(merchant.carrier, heuristic.carrier),
    itemName: preferFullerProductName(
      preferFullerProductName(merchant.itemName, heuristic.itemName),
      bodyBullet,
    ),
    quantity: prefer(merchant.quantity, heuristic.quantity),
    amount: prefer(merchant.amount, heuristic.amount),
    currency: prefer(merchant.currency, heuristic.currency),
    statusHint: prefer(merchant.statusHint, heuristic.statusHint),
    orderedAt: prefer(merchant.orderedAt, heuristic.orderedAt),
    eta: prefer(merchant.eta, heuristic.eta),
    engine:
      heuristic.orderNo || heuristic.trackingNo ? "merged" : "merchant",
    merchant: merchant.merchant,
    warnings,
  };

  if (!merged.orderNo && !merged.trackingNo) {
    warnings.push("商家模板未抽出订单号/运单号，已保留商品名等线索");
  }
  return merged;
}

export function extractHasKeys(extract: MailExtract): boolean {
  return Boolean(extract.orderNo || extract.trackingNo);
}
