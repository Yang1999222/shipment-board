/**
 * 从亚马逊「我的订单」页面复制的文字里，按订单号认合计金额（补价格窗口用）。
 *
 * 纯函数，在浏览器里跑；粘贴的原文不上传、不保存。认不准的宁可不填：
 * - 页面按「下单日期」一类的字切成一张张订单卡，合计只算给同一张卡里的订单号；
 * - 小计、税前、退款、预授权、单价都不当合计；
 * - 同一张卡里「请款额 / Grand Total」优先于「订单总计」，再其次是「合计」；
 * - 同一单号认出几个不同的金额就全部给出来，由用户选；
 * - 下单日期只认写了年份、紧跟在「下单日期」一类字后面的。
 */
import { AMAZON_SITES, siteFromPlatform } from "./amazonSite.ts";
import { orderNoKey } from "./orderNo.ts";

export type PastedAmount = { amount: string; currency: string };
export type PastedOrder = { orderNo: string; /** 空 = 有单号，没认出合计 */ amounts: PastedAmount[] };

const NO_DECIMALS = new Set(["JPY", "KRW"]);

/** 手填或认出来的金额 → 「1234.56」；看不懂、不大于 0、日元带小数都返回 null。 */
export function readAmount(raw: string, currency: string): string | null {
  const s = raw.normalize("NFKC").replace(/[\s'’]/g, "").replace(/^(?:JP¥|CN¥|US\$|[A-Z]{3}|[¥€£$])/i, "").replace(/(?:[A-Z]{3}|[€£$円元])$/i, "");
  const m = /^(\d{1,3}(?:([.,])\d{3})(?:\2\d{3})*|\d+)(?:([.,])(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const [, whole, group, point, cents] = m;
  if (group && group === point) return null;
  // 「1.234」在欧元里是一千二；别的币种看不出是千分位还是写错了
  if (group === "." && !point && currency !== "EUR" && !NO_DECIMALS.has(currency)) return null;
  if (NO_DECIMALS.has(currency) && Number(cents ?? 0)) return null;
  const int = whole!.replace(/[.,]/g, "").replace(/^0+(?=\d)/, "");
  const frac = NO_DECIMALS.has(currency) ? "" : (cents ?? "").replace(/0+$/, "");
  if (int.length > 12 || !(Number(int) || Number(frac))) return null;
  return frac ? `${int}.${frac.padEnd(2, "0")}` : int;
}

/** 站点默认币种；不是亚马逊四站的用订单上登记的，都没有是人民币。 */
export function defaultCurrency(platform: string, registered: string | null): string {
  const site = siteFromPlatform(platform);
  return site ? AMAZON_SITES[site].currency : (registered ?? "CNY");
}

const ORDER_NO = /(?<![\dA-Z-])(?:\d{3}|D\d{2})-\d{7}-\d{7}(?![\d-])/g;
/** 前面是这些字的，说的是退货、换货或上次购买，不是这一单的下单日 */
const NOT_PLACED = /(?:return|replacement|exchange|refund|last|previously|zuletzt|前回の?|上次|上一次)\s*$/i;
const PLACED = /Order placed|Ordered on|Placed on|Bestellung aufgegeben|Bestellt am|Aufgegeben am|注文日|注文確定日|下单日期|下單日期|下单时间|订购日期|訂購日期|订单日期|訂單日期|已下单|已下單/gi;
const LABELS: [number, string][] = [
  [3, "Grand Total|Endbetrag(?: inkl\\. (?:USt|MwSt)\\.?)?|Gesamtsumme|ご請求額|請求額|实付款|实付金额|應付總額|应付总额"],
  [2, "Order Total|Total for this order|Gesamtbetrag|注文合計|ご注文合計|订单总计|订单总额|订单总价|订单合计|訂單總計|訂單總額|訂單合計"],
  [1, "Total|Summe|合計|合计|总计|總計|总额|總額|总价|總價"],
];
const CUR = "JP¥|CN¥|US\\$|JPY|EUR|GBP|USD|CNY|RMB|[¥€£$]";
const NUM = "\\d[\\d.,]*\\d|\\d";
const TOTALS = LABELS.map(([rank, words]) => ({
  rank,
  re: new RegExp(`(?<![\\p{L}\\p{N}-])(?:${words})[ \\t]*(?:\\([^()\\n]{0,30}\\)[ \\t]*)?:?\\s{0,20}(?:(${CUR})\\s?(${NUM})|(${NUM})\\s?(${CUR}|円|元))`, "giu"),
}));
const CURRENCY: Record<string, string> = { "JP¥": "JPY", "¥": "JPY", 円: "JPY", "CN¥": "CNY", RMB: "CNY", 元: "CNY", US$: "USD", $: "USD", "€": "EUR", "£": "GBP" };
/** 合计前面紧挨着这些词，就不是整单合计。 */
const NOT_WHOLE = /(?:sub|before|items?|item\(s\)|shipping|postage|savings|tax|vat|estimated|gift card|voucher|credit|points)\s*$/i;
/** 合计前面不远处有这些词，说的是退款或预授权。 */
const REFUND = /refund|pre-?authori[sz]|erstattung|gutschrift|vorautorisier|返金|返品|仮売上|オーソリ|退款|退货|退貨|预授权|預授權/i;

function clean(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n\t]/g, " ");
}

type Total = PastedAmount & { at: number; rank: number };
type Card = { numbers: { no: string; at: number; end: number }[]; totals: Total[]; /** 这张卡开头写的下单日期 */ day?: string };

const MONTH_NAMES = ["jan", "feb", "mar|mär|mae", "apr", "may|mai", "jun", "jul", "aug", "sep", "oct|okt", "nov", "dec|dez"].map((m) => new RegExp(`^(?:${m})`, "i"));
/** 紧跟在「下单日期」后面的日期，要写了年份才算：2026年12月3日、December 3, 2026、3. Dezember 2026 */
const DAY_AFTER = /^\s{0,20}[:：]?\s{0,20}(?:(20\d{2})\s?[-/.年]\s?(\d{1,2})\s?[-/.月]\s?(\d{1,2})(?!\d)|([a-zä]{3,9})\.?\s(\d{1,2}),?\s(20\d{2})(?!\d)|(\d{1,2})\.?\s([a-zä]{3,9})\.?,?\s(20\d{2})(?!\d))/i;

function dayAfter(text: string): string | undefined {
  const m = DAY_AFTER.exec(text);
  if (!m) return undefined;
  const month = m[2] ? Number(m[2]) : MONTH_NAMES.findIndex((re) => re.test(m[4] ?? m[8]!)) + 1;
  const day = `${m[1] ?? m[6] ?? m[9]}-${String(month).padStart(2, "0")}-${(m[3] ?? m[5] ?? m[7])!.padStart(2, "0")}`;
  const real = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(real.getTime()) && real.toISOString().slice(0, 10) === day ? day : undefined;
}

const same = (a: PastedAmount, b: PastedAmount) => a.amount === b.amount && a.currency === b.currency;
export const mergeAmounts = (...lists: (readonly PastedAmount[])[]): PastedAmount[] =>
  lists.flat().reduce<PastedAmount[]>((out, a) => (out.some((b) => same(a, b)) ? out : [...out, { amount: a.amount, currency: a.currency }]), []);

/** 一组合计里取最可信的那一档；同一档有几个不同的都留着。 */
function best(totals: readonly Total[]): PastedAmount[] {
  const top = Math.max(0, ...totals.map((t) => t.rank));
  return mergeAmounts(totals.filter((t) => t.rank === top));
}

/** 粘贴的文字切成一张张订单卡 */
function readCards(raw: string): Card[] {
  const text = clean(raw);
  const numbers = [...text.matchAll(ORDER_NO)].map((m) => ({ no: m[0], at: m.index, end: m.index + m[0].length }));
  const placed = [...text.matchAll(PLACED)].filter((m) => !NOT_PLACED.test(text.slice(Math.max(0, m.index - 16), m.index)));
  // 打印页：单号紧挨着写在「下单日期」前面，一张接一张。列表页的单号在日期后面，后面还跟着商品
  const heads = placed.map((m) => {
    const n = numbers.findLast((x) => x.end <= m.index);
    return n && m.index - n.end < 60 && text.slice(n.end, m.index).replace(/[\s\p{P}\p{S}]/gu, "").length <= 6 ? n : undefined;
  });
  const last = placed.at(-1);
  const numberFirst = Boolean(last) && heads.every(Boolean) && numbers.every((n) => n.at < last!.index || n.no === heads.at(-1)!.no);
  const starts = [0, ...(numberFirst ? heads.map((h) => h!.at) : placed.map((m) => m.index))];
  const days = [undefined, ...placed.map((m) => dayAfter(text.slice(m.index + m[0].length, m.index + m[0].length + 80)))];
  const totals: Total[] = [];
  for (const { rank, re } of TOTALS)
    for (const m of text.matchAll(re)) {
      const currency = CURRENCY[(m[1] ?? m[4])!.toUpperCase()] ?? (m[1] ?? m[4])!.toUpperCase();
      const amount = readAmount((m[2] ?? m[3])!, currency);
      // 往前只看到这张卡的开头或上一个订单号，上一单的「已退款」不算
      const from = Math.max(m.index - 60, ...starts.filter((s) => s <= m.index), ...numbers.filter((n) => n.end <= m.index).map((n) => n.end));
      const before = text.slice(from, m.index);
      if (amount && !NOT_WHOLE.test(before) && !REFUND.test(before)) totals.push({ amount, currency, at: m.index, rank });
    }
  totals.sort((a, b) => a.at - b.at);

  const cards: Card[] = [];
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? Infinity;
    const inside = <T extends { at: number }>(list: T[]) => list.filter((x) => x.at >= start && x.at < end);
    const card: Card = { numbers: inside(numbers), totals: inside(totals), day: days[i] };
    cards.push(card);
  });
  return cards;
}

export type PastedDay = { orderNo: string; day: string };
/** 认出来的下单日期。一张卡里有几个单号的、同一单写了两个日期的，说不准是谁的，不要。 */
export function readOrderDays(raw: string): PastedDay[] {
  const found = new Map<string, Set<string>>();
  for (const { numbers, day } of readCards(raw)) {
    const own = new Set(numbers.map((n) => n.no));
    if (day && own.size === 1) for (const no of own) found.set(no, (found.get(no) ?? new Set()).add(day));
  }
  return [...found].flatMap(([orderNo, days]) => (days.size === 1 ? [{ orderNo, day: [...days][0]! }] : []));
}

export function readOrderPaste(raw: string): PastedOrder[] {
  const cards = readCards(raw);

  const out = new Map<string, PastedAmount[]>();
  const add = (no: string, amounts: PastedAmount[]) => out.set(no, mergeAmounts(out.get(no) ?? [], amounts));
  for (const { numbers: ns, totals: ts } of cards) {
    if (new Set(ns.map((n) => n.no)).size <= 1) {
      if (ns[0]) add(ns[0].no, best(ts));
      continue;
    }
    // 一段里有几个单号（没复制到下单日期）：第一个单号前面就有合计，说明合计写在单号前面
    const totalFirst = ts.some((t) => t.at < ns[0]!.at);
    ns.forEach((n, i) => {
      const lo = totalFirst ? (ns[i - 1]?.end ?? 0) : n.end;
      const hi = totalFirst ? n.at : (ns[i + 1]?.at ?? Infinity);
      const near = ts.filter((t) => t.at >= lo && t.at < hi);
      add(n.no, best(totalFirst ? near.slice(-1) : near));
    });
  }
  return [...out].map(([orderNo, amounts]) => ({ orderNo, amounts }));
}

export type PriceDraft = { amount: string; currency: string; /** 金额是粘贴填的，用户没动过 */ pasted?: boolean; /** 粘贴里认出来的 */ options?: PastedAmount[] };
export type PriceDrafts = Readonly<Record<string, PriceDraft>>;
export type PasteSummary = { filled: number; choose: number; noAmount: number; unknown: number };
type Row = { orderId: string; orderNo: string | null; currency: string };

/** 把认出来的填进输入框：不盖掉手填的；金额不止一个、或表里有两单同号的，留给用户选。 */
export function applyPaste(rows: readonly Row[], drafts: PriceDrafts, found: readonly PastedOrder[]): { drafts: PriceDrafts; summary: PasteSummary } {
  const next: Record<string, PriceDraft> = { ...drafts };
  const summary: PasteSummary = { filled: 0, choose: 0, noAmount: 0, unknown: 0 };
  for (const f of found) {
    const hits = rows.filter((r) => orderNoKey(r.orderNo) === orderNoKey(f.orderNo));
    if (!hits.length) summary.unknown++;
    else if (!f.amounts.length) summary.noAmount += hits.length;
    else
      for (const r of hits) {
        const old = next[r.orderId];
        const options = mergeAmounts(old?.options ?? [], f.amounts);
        const typed = old && !old.pasted && old.amount.trim() ? old : null;
        if (typed) {
          next[r.orderId] = { ...typed, options };
          // 已经在几个金额里选过、这次又没有新的，不用再选
          const settled = options.some((o) => isPicked(typed, o)) && options.length === Math.max(1, typed.options?.length ?? 0);
          if (!settled) summary.choose++;
          else summary.filled++;
        } else if (options.length > 1 || hits.length > 1) {
          next[r.orderId] = { amount: "", currency: old?.currency ?? r.currency, options };
          summary.choose++;
        } else {
          next[r.orderId] = { ...options[0]!, pasted: true, options };
          summary.filled++;
        }
      }
  }
  return { drafts: next, summary };
}

export const isPicked = (d: PriceDraft, o: PastedAmount) => d.currency === o.currency && readAmount(d.amount, d.currency) === o.amount;
