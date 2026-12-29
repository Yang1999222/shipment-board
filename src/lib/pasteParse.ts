import { buildMergeKey } from "../domain/mergeKey.ts";
import { guessCarrier, normalizeTrackingNo } from "./tracking.ts";
import { findUspsImpb } from "../domain/uspsImpb.ts";
import { detectAmazonSite, isAmazonOrderNo, siteFromOrderNo } from "../../shared/domain/amazonSite.ts";
import { labeledItem } from "../../shared/domain/itemLabel.ts";
import { findQuantity } from "../../shared/domain/mailItems.ts";

export type PasteFieldStatus = "ok" | "pending_confirm" | "empty";

export type PasteCandidate = {
  id: string;
  platform?: string;
  orderNo?: string;
  mergeKey?: string | null;
  orderedAt?: string;
  itemName?: string;
  quantity?: number;
  unitPrice?: number;
  amount?: number;
  /** v2.4.0: the 金额 text while it is being edited ("1,299", "$12"). */
  amountText?: string;
  currency?: string;
  carrier?: string;
  trackingNo?: string;
  statusHint?: string;
  eta?: string;
  notes?: string;
  fieldStatus: Record<string, PasteFieldStatus>;
  rawSnippet: string;
};

export type PasteParseResult = {
  engine: "heuristic" | "ai";
  candidates: PasteCandidate[];
  warnings: string[];
};

const PLATFORM_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "Amazon.co.jp", re: /Amazon\.co\.jp|亚马逊日本|日亚|アマゾン/i },
  { name: "Amazon.co.uk", re: /Amazon\.co\.uk|亚马逊英国|英亚/i },
  { name: "Amazon.de", re: /Amazon\.de(?![a-z])|亚马逊德国|德亚/i },
  { name: "Amazon.com", re: /Amazon\.com(?!\.[a-z])|亚马逊美国|美亚/i },
  { name: "Buy&Ship", re: /Buy\s*&\s*Ship|BuyandShip/i },
  { name: "MyUS", re: /MyUS|Access USA/i },
  { name: "唯品会", re: /唯品会|VIP\.COM/i },
  { name: "iHerb", re: /iHerb/i },
  // HTML 的 target="_blank"、链接里的 target_id= 都不是店名
  { name: "Target", re: /(?<![\w=&?.\/-])Target(?![\w=-])|(?<![\w-])target\.com(?![\w.])/ },
  { name: "Google Store", re: /Google Store|Google ストア/i },
  { name: "Apple Store", re: /Apple Store|Apple Gift Card/i },
  { name: "Hume Health", re: /Hume Health|Hume Band/i },
];

const ORDER_NO_PATTERNS: RegExp[] = [
  /注文番号[:：\s]*([0-9]{3}-[0-9]{7}-[0-9]{7})/i,
  /Order\s*(?:#\s*)?([0-9]{3}-[0-9]{7}-[0-9]{7})/i,
  /订单号[:：\s]*([0-9]{10,20})/i,
  /订单\s*(?:#\s*)?([0-9A-Z.#-]{6,32})/i,
  /\b([0-9]{3}-[0-9]{7}-[0-9]{7})\b/,
  /\b(GS\.[0-9]{4}-[0-9]{4}-[0-9]{4})\b/i,
  /\b(SH-[0-9]{5,})\b/i,
  /\b(SHHUME#[0-9]+)\b/i,
  /\b(W[0-9]{10})\b/,
];

const TRACKING_PATTERNS: RegExp[] = [
  /\b(ESECMJ[0-9]+)\b/i,
  /\b(1Z[0-9A-Z]{16})\b/i,
  /\b(SF[0-9A-Z]{10,})\b/i,
  /\b(TBA[0-9]{10,})\b/i,
  /\b(EX[0-9]{9}HK)\b/i,
  /\b([0-9]{4}-[0-9]{4}-[0-9]{4})\b/,
  /\b([A-Z]{2}[0-9]{9}[A-Z]{2})\b/i,
  /运单号[:：\s]*([A-Z0-9-]{8,32})/i,
  /运单[:：\s]*([A-Z0-9-]{8,32})/i,
  /追跡番号[:：\s]*([A-Z0-9-]{8,32})/i,
  /Tracking\s*(?:(?:number|no\.?|[:：#])[:：\s#]*)?([A-Z0-9-]{8,32})/i,
  // Bare long digits only when labeled — avoids QQ 号 / 手机号误识别
  /(?:运单号|运单|追跡番号|Tracking|快递单号)[:：\s#]*([0-9]{10,15})\b/i,
];

const STATUS_PATTERNS: { status: string; re: RegExp }[] = [
  { status: "已签收", re: /已签收|配達完了|Delivered|送达/i },
  { status: "待取件", re: /待取件|可集运|驿站|自提/i },
  { status: "运输中", re: /运输中|已发货|Shipped|発送|出荷|InTransit/i },
  { status: "已取消", re: /已取消|canceled|cancelled/i },
  { status: "待发货", re: /待发货|订单确认|ご注文/i },
];

function fieldStatus(value: unknown, pending = false): PasteFieldStatus {
  if (pending) return "pending_confirm";
  if (value === null || value === undefined) return "empty";
  if (typeof value === "string" && value.trim() === "") return "empty";
  return "ok";
}

export function detectPlatform(text: string): string | undefined {
  for (const p of PLATFORM_PATTERNS) {
    if (p.re.test(text)) return p.name;
  }
  return undefined;
}

export function detectCurrency(text: string): string | undefined {
  if (/JPY|円|¥\s*[0-9]|JP¥/i.test(text)) return "JPY";
  if (/USD|\$\s*[0-9]/i.test(text)) return "USD";
  if (/CNY|人民币|RMB/i.test(text)) return "CNY";
  if (/EUR|€/i.test(text)) return "EUR";
  if (/HKD/i.test(text)) return "HKD";
  if (/GBP|£/i.test(text)) return "GBP";
  return undefined;
}

const MAX_PASTE_PARSE_CHARS = 20_000;

function detectAmount(text: string): { amount?: number; pending?: boolean } {
  const labelRe = /(?:合計|合计|Total|总额|金额|Declared value)/gi;
  let lab: RegExpExecArray | null;
  while ((lab = labelRe.exec(text)) !== null) {
    const start = lab.index + lab[0].length;
    let rest = text.slice(start, start + 64).replace(/^[:：\s]+/, "");
    const curCode = /^[A-Z]{1,3}/i.exec(rest);
    if (curCode) rest = rest.slice(curCode[0].length).replace(/^\s+/, "");
    if (rest.length > 0 && "¥$€£".includes(rest[0]!)) {
      rest = rest.slice(1).replace(/^\s+/, "");
    }
    const num = /^([0-9]+(?:\.[0-9]+)?)/.exec(rest);
    if (!num) continue;
    const amount = Number(num[1]);
    if (!Number.isFinite(amount)) return { pending: true };
    return { amount };
  }
  // Only accept known currency codes — avoid ESECMJ911… → amount=911…
  const loose = text.match(
    /\b(JPY|USD|CNY|EUR|HKD|GBP)\s*([0-9]+(?:\.[0-9]+)?)\b/i,
  );
  if (!loose) return {};
  const amount = Number(loose[2]);
  if (!Number.isFinite(amount)) return { pending: true };
  return { amount };
}

function detectOrderedAt(text: string): { value?: string; pending?: boolean } {
  const m = text.match(
    /(?:下单|注文日|Order date|下单时间)[:：\s]*([0-9]{4}[-/年][0-9]{1,2}[-/月][0-9]{1,2}日?)/i,
  );
  if (m) return { value: m[1]!.replace(/[年月]/g, "-").replace(/日/, "") };
  const loose = text.match(/\b(20[0-9]{2}-[0-9]{2}-[0-9]{2})\b/);
  if (loose) return { value: loose[1], pending: true };
  return {};
}

function detectItem(text: string): { name?: string; quantity?: number } {
  const name =
    labeledItem(text)?.slice(0, 80).trim() ||
    text.match(/「([^」]{2,60})」/)?.[1]?.trim();
  return {
    name,
    quantity: findQuantity(text),
  };
}

function detectStatus(text: string): string | undefined {
  for (const s of STATUS_PATTERNS) {
    if (s.re.test(text)) return s.status;
  }
  return undefined;
}

function detectEta(text: string): { value?: string; pending?: boolean } {
  const m = text.match(
    /(?:预计送达|ETA|配達予定|预计)[:：\s]*([0-9]{4}[-/年][0-9]{1,2}[-/月][0-9]{1,2}日?[^.\n]{0,20})/i,
  );
  if (m) return { value: m[1]!.trim(), pending: /～|-/u.test(m[1]!) };
  return {};
}

function unique<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

export function collectOrderNos(text: string): string[] {
  const found: string[] = [];
  for (const re of ORDER_NO_PATTERNS) {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
    const global = new RegExp(re.source, flags);
    for (const m of text.matchAll(global)) {
      if (m[1]) found.push(m[1].trim());
    }
  }
  return unique(found);
}

export function collectTrackingNos(text: string): string[] {
  // v2.34.1 USPS barcode numbers (UPS Ground Saver): only with a valid check digit.
  const found: string[] = [...findUspsImpb(text)];
  const seen = new Set(found);
  for (const re of TRACKING_PATTERNS) {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
    const global = new RegExp(re.source, flags);
    for (const m of text.matchAll(global)) {
      const raw = (m[1] || "").trim();
      if (!raw) continue;
      // Skip values that look like Amazon order ids
      if (/^\d{3}-\d{7}-\d{7}$/.test(raw)) continue;
      if (/^20\d{2}/.test(raw) && raw.length === 8) continue;
      // A labeled number that is part of a USPS barcode number already taken.
      const no = normalizeTrackingNo(raw);
      if (seen.has(no) || found.some((f) => f !== raw && f.startsWith(no))) continue;
      seen.add(no);
      found.push(no);
    }
  }
  return found;
}

function splitBlocks(text: string): string[] {
  const parts = text
    .split(/\n{2,}|---+|=====+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 8);
  return parts.length ? parts : [text.trim()].filter(Boolean);
}

/** 一段文字里和单号无关的几项：里面有几百个单号也只读一遍。 */
function readBlock(block: string) {
  const sites = new Map<string | null, string | undefined>();
  return {
    platform: detectPlatform(block),
    /** 亚马逊格式的订单号，文字里没写站点时按四站规则判断；订单号只看是哪个站的 */
    siteOf(orderNo: string | undefined): string | undefined {
      const key = siteFromOrderNo(orderNo);
      if (!sites.has(key)) sites.set(key, detectAmazonSite({ text: block, orderNo })?.platform);
      return sites.get(key);
    },
    currency: detectCurrency(block),
    amount: detectAmount(block),
    ordered: detectOrderedAt(block),
    item: detectItem(block),
    statusHint: detectStatus(block),
    eta: detectEta(block),
    carrier: block.match(/(?:承运商|物流公司|配送業者|Carrier)[:：\s]*([^\n，。]{2,20})/i)?.[1]?.trim(),
  };
}

function buildCandidate(
  block: string,
  read: ReturnType<typeof readBlock>,
  orderNo?: string,
  trackingNo?: string,
  index = 0,
): PasteCandidate {
  const platform = read.platform ?? (isAmazonOrderNo(orderNo) ? read.siteOf(orderNo) : undefined);
  const { currency, ordered, item, statusHint, eta } = read;
  const { amount, pending: amountPending } = read.amount;
  const carrierGuess = trackingNo ? guessCarrier(trackingNo) : null;
  const carrier = read.carrier || carrierGuess?.name;

  const mergeKey = buildMergeKey({ platform, orderNo });
  const fieldStatusMap: Record<string, PasteFieldStatus> = {
    platform: fieldStatus(platform, !platform && Boolean(orderNo || trackingNo)),
    orderNo: fieldStatus(orderNo),
    orderedAt: fieldStatus(ordered.value, ordered.pending),
    itemName: fieldStatus(item.name, !item.name),
    quantity: fieldStatus(item.quantity),
    amount: fieldStatus(amount, amountPending || amount === undefined),
    currency: fieldStatus(currency, !currency && amount !== undefined),
    carrier: fieldStatus(carrier, Boolean(trackingNo) && !carrier),
    trackingNo: fieldStatus(trackingNo),
    statusHint: fieldStatus(statusHint, !statusHint),
    eta: fieldStatus(eta.value, eta.pending),
  };

  return {
    id: `cand-${index}-${(orderNo || trackingNo || "x").slice(0, 12)}`,
    platform,
    orderNo,
    mergeKey,
    orderedAt: ordered.value,
    itemName: item.name,
    quantity: item.quantity,
    amount,
    currency,
    carrier,
    trackingNo,
    statusHint,
    eta: eta.value,
    notes: undefined,
    fieldStatus: fieldStatusMap,
    rawSnippet: block.slice(0, 400),
  };
}

/**
 * Heuristic paste parser. Never invents missing fields — leaves them empty / pending_confirm.
 * One paste may yield multiple candidates (orders × tracking numbers).
 */
export function parsePasteHeuristic(raw: string): PasteParseResult {
  const text = raw.slice(0, MAX_PASTE_PARSE_CHARS).trim();
  const warnings: string[] = [];
  if (!text) {
    return { engine: "heuristic", candidates: [], warnings: ["粘贴内容为空"] };
  }

  const blocks = splitBlocks(text);
  const candidates: PasteCandidate[] = [];
  let idx = 0;

  for (const block of blocks) {
    let facts: ReturnType<typeof readBlock> | undefined;
    const read = () => (facts ??= readBlock(block));
    const orderNos = collectOrderNos(block);
    const trackingNos = collectTrackingNos(block);

    if (orderNos.length === 0 && trackingNos.length === 0) {
      // Still offer one sparse candidate if platform/status keywords exist
      if (detectPlatform(block) || detectStatus(block)) {
        candidates.push(buildCandidate(block, read(), undefined, undefined, idx++));
        warnings.push("有一段文本未识别到订单号或运单号，已标待确认");
      }
      continue;
    }

    if (orderNos.length && trackingNos.length) {
      // Pair: if one order + many trackings → one candidate per tracking
      if (orderNos.length === 1) {
        for (const t of trackingNos) {
          candidates.push(buildCandidate(block, read(), orderNos[0], t, idx++));
        }
      } else {
        for (const o of orderNos) {
          candidates.push(buildCandidate(block, read(), o, trackingNos[0], idx++));
        }
        if (trackingNos.length > 1) {
          warnings.push("多订单且多运单时未自动配对全部运单，请人工核对");
        }
      }
      continue;
    }

    for (const o of orderNos) {
      candidates.push(buildCandidate(block, read(), o, undefined, idx++));
    }
    for (const t of trackingNos) {
      candidates.push(buildCandidate(block, read(), undefined, t, idx++));
    }
  }

  if (candidates.length === 0) {
    warnings.push("未能识别订单或运单，请改用手动填写");
  }

  return { engine: "heuristic", candidates, warnings };
}

export function redactForModel(text: string): string {
  return text
    .replace(/1[3-9]\d{9}/g, "[PHONE]")
    .replace(
      /[\u4e00-\u9fff]{2,10}(?:省|市|区|县|镇|路|街|号)[^\n]{0,30}/g,
      "[ADDRESS]",
    )
    .replace(
      // 一串字整个吃掉，后面不是域名的原样留下
      /\b[A-Z0-9._%+-]+(?:@[A-Z0-9.-]+\.[A-Z]{2,}\b)?/gi,
      (m) => (m.includes("@") ? "[EMAIL]" : m),
    );
}
