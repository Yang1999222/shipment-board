/**
 * v2.33.0 截图识别：从识别出的一行行文字里挑出订单号、物品名称、金额（币种）、运单号、购物平台，
 * 每项带可信度（高 / 中 / 低）和在截图上的位置。纯函数，单元测试见 tests/ocrFields.test.ts。
 *
 * 只认截图里真有的内容；购物平台没写出来时可以按订单号格式和币种「推断」，并明说是推断的。
 */
import { collectOrderNos, collectTrackingNos, detectCurrency, detectPlatform } from "./pasteParse.ts";
import { normalizeTrackingNo } from "./tracking.ts";

export type OcrBox = { x: number; y: number; w: number; h: number };
/** 识别出的一行：文字、可信度 0–100、位置（原图像素）。 */
export type OcrLine = { text: string; conf: number; box: OcrBox };

export type OcrFieldKey = "orderNo" | "itemName" | "amount" | "trackingNo" | "platform";
export type OcrConfidence = "high" | "medium" | "low";

export type OcrField = {
  key: OcrFieldKey;
  label: string;
  value: string;
  /** 只有金额有 */
  currency?: string;
  conf: OcrConfidence;
  /** 截图上的位置（推断出来的没有） */
  box?: OcrBox;
  /** 中 / 低时提醒核对的话 */
  hint?: string;
  /** 截图里没写，是推断的（购物平台） */
  inferred?: boolean;
};

export type OcrExtract = { fields: OcrField[]; missing: OcrFieldKey[]; text: string };

export const OCR_FIELD_LABELS: Record<OcrFieldKey, string> = {
  orderNo: "订单号",
  itemName: "物品名称",
  amount: "金额",
  trackingNo: "运单号",
  platform: "购物平台",
};
export const OCR_FIELD_ORDER: OcrFieldKey[] = ["orderNo", "itemName", "amount", "trackingNo", "platform"];
export const CONF_LABEL: Record<OcrConfidence, string> = { high: "高", medium: "中", low: "低" };

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー";

/**
 * 识别结果的常见毛病：全角字符、中日文字之间多出空格、数字之间多出空格、数字里混进 O / l。
 */
export function cleanOcrText(raw: string): string {
  let s = raw.normalize("NFKC").replace(/[\t ]+/g, " ").trim();
  s = s.replace(new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, "gu"), "");
  s = s.replace(/(?<=\d)\s*-\s*(?=\d)/g, "-");
  s = s.replace(/(?<=\d)\s+(?=\d)/g, "");
  s = s.replace(/(?<=\d)\s*,\s*(?=\d{3}\b)/g, ",");
  s = s.replace(/(?<=[\d-])[OoQD](?=[\d-])/g, "0").replace(/(?<=[\d-])[Il|](?=[\d-])/g, "1");
  // 标签后的冒号前后空格
  s = s.replace(/\s*:\s*/g, ": ");
  return s;
}

function level(conf: number): OcrConfidence {
  if (conf >= 85) return "high";
  if (conf >= 65) return "medium";
  return "low";
}

const squash = (s: string) => s.replace(/[\s\-,.]/g, "").toUpperCase();

type Line = OcrLine & { clean: string };

function lineOf(lines: Line[], value: string): Line | undefined {
  const v = squash(value);
  if (!v) return undefined;
  return lines.find((l) => squash(l.clean).includes(v));
}

const AMOUNT_LABEL =
  /(ご請求額|請求額|注文合計|お支払い金額|合計|合计|实付款?|实付金额|订单总额|应付|总额|总计|金额|Order\s*total|Grand\s*total|Total)/i;
const MONEY = /(?:(JPY|USD|CNY|RMB|EUR|GBP|HKD|US\$|JP¥|[¥$€£])\s*)?([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(\.[0-9]{1,2})?(?:\s*(円|元))?/;
const TRACK_LABEL = /(配送伝票番号|お問い合わせ伝票番号|伝票番号|お問い合わせ番号|追跡番号|运单号|快递单号|物流单号|Tracking\s*(?:number|no\.?|#)?)/i;
const ITEM_LABEL = /(?:商品名称|商品名|商品|品名|物品名称|Item)\s*[:：]\s*(.{2,80})/i;
/** 不是商品名的行：标签、日期、店铺 / 数量说明等 */
const NOT_ITEM =
  /(注文|订单|訂單|合計|合计|請求|配送|伝票|数量|販売|出荷|発送|お届け|支払|ポイント|税込|送料|小计|小計|运费|Total|Order|Ship|Sold\s*by|Qty|运单|金额|日期|Date|地址|收货|amazon\.|www\.|https?:)/i;

function currencyOf(token: string | undefined, text: string): string | undefined {
  if (!token) return detectCurrency(text);
  const t = token.toUpperCase();
  if (t === "円" || t === "JP¥" || t === "JPY") return "JPY";
  if (t === "元" || t === "RMB" || t === "CNY") return "CNY";
  if (t === "US$" || t === "USD" || t === "$") return "USD";
  if (t === "€" || t === "EUR") return "EUR";
  if (t === "£" || t === "GBP") return "GBP";
  if (t === "HKD") return "HKD";
  if (t === "¥") return /円|税込|注文|Amazon\.co\.jp|日本/.test(text) ? "JPY" : "CNY";
  return detectCurrency(text);
}

function findAmount(lines: Line[], text: string): OcrField | null {
  const pick = (l: Line, from: string): OcrField | null => {
    const m = from.slice(0, 80).match(MONEY);
    if (!m || !m[2]) return null;
    const cur = m[1] || m[4];
    const value = `${m[2].replace(/,/g, "")}${m[3] ?? ""}`;
    if (!Number(value)) return null;
    return { key: "amount", label: OCR_FIELD_LABELS.amount, value, currency: currencyOf(cur, text), conf: level(l.conf), box: l.box };
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const lab = l.clean.match(AMOUNT_LABEL);
    if (!lab) continue;
    const start = (lab.index ?? 0) + lab[0].length;
    const after = l.clean.slice(start, start + 80);
    const same = pick(l, after);
    if (same) return same;
    const next = lines[i + 1];
    if (next) {
      const f = pick(next, next.clean.slice(0, 80));
      if (f) return f;
    }
  }
  // 没有「合计」之类的标签：找带币种的金额
  for (const l of lines) {
    const m = l.clean.match(/(JPY|USD|CNY|RMB|EUR|GBP|HKD|US\$|JP¥|[¥$€£])\s*[0-9]|[0-9]\s*(円|元)/);
    if (!m) continue;
    const start = Math.max(0, m.index ?? 0);
    const f = pick(l, l.clean.slice(start, start + 80));
    if (f) return { ...f, conf: f.conf === "high" ? "medium" : f.conf };
  }
  return null;
}

function findTracking(lines: Line[], text: string, orderNo?: string): OcrField | null {
  const ok = (v: string) => v.length >= 8 && v !== orderNo && !/^\d{3}-\d{7}-\d{7}$/.test(v);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const lab = l.clean.match(TRACK_LABEL);
    if (!lab) continue;
    const after = l.clean.slice((lab.index ?? 0) + lab[0].length).replace(/^[:#\s]+/, "");
    const tok = after.match(/^[A-Z0-9][A-Z0-9-]{7,31}/i)?.[0];
    if (tok && ok(normalizeTrackingNo(tok))) return field("trackingNo", normalizeTrackingNo(tok), l);
    const next = lines[i + 1];
    const tok2 = next?.clean.match(/^[A-Z0-9][A-Z0-9-]{7,31}/i)?.[0];
    if (next && tok2 && ok(normalizeTrackingNo(tok2))) return field("trackingNo", normalizeTrackingNo(tok2), next);
  }
  const found = collectTrackingNos(text).filter(ok)[0];
  if (!found) return null;
  const l = lineOf(lines, found);
  return field("trackingNo", found, l);
}

function field(key: OcrFieldKey, value: string, l: Line | undefined): OcrField {
  return { key, label: OCR_FIELD_LABELS[key], value, conf: l ? level(l.conf) : "low", box: l?.box };
}

function findItem(lines: Line[], orderLine?: Line): OcrField | null {
  for (const l of lines) {
    const m = l.clean.match(ITEM_LABEL);
    if (m?.[1]) return { ...field("itemName", m[1].trim(), l) };
  }
  const texty = (l: Line) => {
    const s = l.clean;
    if (s.length < 4 || s.length > 80 || NOT_ITEM.test(s)) return false;
    if (/^\d{4}[-/年]\d{1,2}/.test(s)) return false;
    const letters = (s.match(new RegExp(`[A-Za-z${CJK}]`, "gu")) || []).length;
    return letters >= 3 && letters / s.length >= 0.45;
  };
  const start = orderLine ? lines.indexOf(orderLine) + 1 : 0;
  const after = lines.slice(start).find(texty) ?? lines.find(texty);
  if (!after) return null;
  // 没有「商品」标签，是按位置猜的：最多算「中」
  const f = field("itemName", after.clean, after);
  return { ...f, conf: f.conf === "high" ? "medium" : f.conf };
}

/** 从识别结果挑字段。lines 是 recognizeImage 的结果，顺序从上到下。 */
export function extractOcrFields(raw: OcrLine[]): OcrExtract {
  const lines: Line[] = raw.map((l) => ({ ...l, clean: cleanOcrText(l.text) })).filter((l) => l.clean);
  const text = lines.map((l) => l.clean).join("\n");
  const fields: OcrField[] = [];

  const orderNo = collectOrderNos(text)[0] ?? text.match(/\b(\d{3}-\d{7}-\d{7})\b/)?.[1];
  const orderLine = orderNo ? lineOf(lines, orderNo) : undefined;
  if (orderNo) fields.push(field("orderNo", orderNo, orderLine));

  const item = findItem(lines, orderLine);
  if (item) fields.push(item);

  const amount = findAmount(lines, text);
  if (amount) fields.push(amount);

  const tracking = findTracking(lines, text, orderNo);
  if (tracking) fields.push(tracking);

  const platform = detectPlatform(text);
  if (platform) {
    const l = lines.find((x) => detectPlatform(x.clean) === platform);
    fields.push(field("platform", platform, l));
  } else if (orderNo && /^\d{3}-\d{7}-\d{7}$/.test(orderNo)) {
    // 亚马逊的订单号格式；按币种 / 日文判断是哪个站
    const jp = amount?.currency === "JPY" || /注文|円|税込/.test(text);
    const us = amount?.currency === "USD";
    const guess = jp ? "Amazon.co.jp" : us ? "Amazon.com" : null;
    if (guess) fields.push({ key: "platform", label: OCR_FIELD_LABELS.platform, value: guess, conf: "low", inferred: true });
  }

  for (const f of fields) {
    if (f.conf === "high" || f.inferred) continue;
    f.hint = f.key === "orderNo" || f.key === "trackingNo" || f.key === "amount" ? "数字可能有误，请核对" : "看得不太清，请核对";
  }
  fields.sort((a, b) => OCR_FIELD_ORDER.indexOf(a.key) - OCR_FIELD_ORDER.indexOf(b.key));
  const missing = OCR_FIELD_ORDER.filter((k) => !fields.some((f) => f.key === k && !f.inferred));
  return { fields, missing, text };
}
