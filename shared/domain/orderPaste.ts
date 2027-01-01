/**
 * 从亚马逊「我的订单」页面复制的文字里，按订单号认合计金额（补价格窗口用）。
 *
 * 纯函数，在浏览器里跑；粘贴的原文不上传、不保存。认不准的宁可不填：
 * - 页面按「下单日期」一类的字切成一张张订单卡，合计只算给同一张卡里的订单号；
 * - 列表页、详情页的单号写在日期后面，打印页写在前面。两张都能认领的单号，两边都不认，数出来告诉人；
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
export const NOT_PLACED = /(?:return|replacement|exchange|refund|last|previous(?:ly)?|zuletzt|ersatz|umtausch|rücksendung|retoure|(?:前回|交換品?|返品)の?|(?:上次|上一次|换货|換貨|退货|退貨)的?)\s*$/i;
export const PLACED = /Order placed|Ordered on|Placed on|(?<![\p{L}-])Order date|Bestellung aufgegeben(?: am)?|Bestellt am|Aufgegeben am|注文日|注文確定日|下单日期|下單日期|下单时间|订购日期|訂購日期|订单日期|訂單日期|(?:已下单|已下單)(?!\s?\d+\s?[笔筆个個])/giu;
/** 紧跟在这些字后面的单号是换货之前的那一单，不是这一张的 */
const OTHER_ORDER = /(?:交換元|元の注文|换货前|換貨前|原订单|原訂單|原来的订单|original order|ursprüngliche|(?:replacement|exchange) for|(?:ersatz|umtausch) für)\D{0,30}$/i;
/** 列表页里跟在单号后面的按钮和状态：有这些，单号就是前面那张的 */
const LIST_TAIL = /order details|buy it again|track package|delivered|cancell?ed|arriving|bestelldetails|nochmals kaufen|zugestellt|storniert|注文内容を表示|注文の詳細|領収書等|再度購入|配達済み|キャンセル済み|订单详情|訂單詳情|再次购买|再次購買|已送达|已送達|已取消/i;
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
type No = { no: string; at: number; end: number };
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

function readTotals(text: string, marks: readonly { at: number; end: number }[]): Total[] {
  const totals: Total[] = [];
  const seen = new Set<number>();
  for (const { rank, re } of TOTALS) {
    let i = 0;
    for (const m of text.matchAll(re)) {
      // 「Grand Total: $5」里的「Total: $5」是同一个
      const end = m.index + m[0].length;
      if (seen.has(end)) continue;
      seen.add(end);
      const currency = CURRENCY[(m[1] ?? m[4])!.toUpperCase()] ?? (m[1] ?? m[4])!.toUpperCase();
      const amount = readAmount((m[2] ?? m[3])!, currency);
      // 往前只看到上一个日期或订单号，上一单的「已退款」不算
      while (i < marks.length && marks[i]!.end <= m.index) i++;
      const before = text.slice(Math.max(0, m.index - 60, i ? marks[i - 1]!.end : 0), m.index);
      if (amount && !NOT_WHOLE.test(before) && !REFUND.test(before)) totals.push({ amount, currency, at: m.index, rank });
    }
  }
  return totals.sort((a, b) => a.at - b.at);
}

const letters = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "").length;
/** 单号和后面的「下单日期」离得近：约 40 个字以内，或者只隔一行。 */
function isClose(gap: string): boolean {
  const lines = gap.split("\n").map(letters);
  return lines.reduce((a, b) => a + b, 0) <= 40 || (lines.length === 3 && lines[0]! <= 20 && lines[1]! <= 100 && lines[2]! <= 20);
}
const FAR = 400;

/** 从一个「下单日期」到下一个为止 */
type Card = {
  at: number;
  /** 认准了单号以后，这一张从哪里开始：打印页从前面的单号算起 */
  start: number;
  day?: string;
  /** 紧挨着写在日期前面的单号：是打印页就是这一张的，是列表页就是上一张剩下的 */
  head?: No;
  /** 写在日期后面的单号；紧挨着下一个日期的那个不算 */
  own: Set<string>;
  /** 后面只有一个单号，又紧挨着下一个日期：这一张和下一张都能认领 */
  shared: boolean;
  /** 单号前面写着「订单总计 / Grand Total」，后面又没有列表页的字：可能是下一张打印页的开头 */
  doubt: boolean;
  /** 认准的单号；说不准就空着 */
  no?: string;
};

/** 定下每张卡是哪个单号的。`cutBefore`：最前面的单号前面还有列表页的合计，那是一张没头的卡 */
function settle(cards: Card[], cutBefore: boolean): void {
  for (let i = 0, j = 0; i < cards.length; i = j) {
    // 靠「两张都能认领」的单号连着的几张，要么都是打印页，要么都是列表页
    for (j = i + 1; cards[j - 1]!.shared; ) j++;
    const run = cards.slice(i, j);
    const last = run.at(-1)!;
    const sole = last.own.size === 1 ? [...last.own][0] : undefined;
    // 上一张自己写了两遍单号，第二遍挨着这个日期
    const repeat = i > 0 && run[0]!.head && cards[i - 1]!.own.has(run[0]!.head.no) && sole;
    const head = repeat ? undefined : run[0]!.head;
    const print = (list: readonly Card[]) => list.forEach((c) => Object.assign(c, { no: c.head!.no, start: c.head!.at }));
    const whole = head && (i > 0 || !cutBefore);
    if (last.head && last.own.has(last.head.no)) {
      // 日期前后写着同一个单号。前面几张也都是这个单号的，是同一单贴了几遍
      if (whole) print(run);
      else if (run.slice(1).every((c) => c.head!.no === last.head!.no)) run.forEach((c) => (c.no = last.head!.no));
      else print([last]);
    }
    // 最后这张后面没有单号：最前面那张也有自己的，才整段当打印页
    else if (!last.own.size) print(whole ? run : []);
    // 最后这张的单号写在后面，离下一个日期又远：这几张都是列表页。只有一张、前面又没有单号的也是
    else if (sole && ((cards[j] && !cards[j]!.head) || (run.length === 1 && !head && (cards[j] || !last.doubt)))) run.forEach((c, n) => (c.no = c === last ? sole : run[n + 1]!.head!.no));
  }
}

/** 一段没有下单日期的文字：要么每个合计都写在单号前面（列表页），要么都写在后面，不整齐的不认。 */
function readUndated(numbers: readonly No[], totals: readonly Total[]): { no: string; totals: Total[] | null }[] {
  const list = numbers.filter((n, i) => n.no !== numbers[i - 1]?.no);
  if (!totals.length) return list.map((n) => ({ no: n.no, totals: [] }));
  // slots[i] 在第 i 个单号前面，最后一格在末尾
  const slots: Total[][] = [...list.map(() => []), []];
  let i = 0;
  for (const t of totals) {
    while (i < list.length && list[i]!.at < t.at) i++;
    slots[i]!.push(t);
  }
  const [before, after] = [slots.slice(0, -1), slots.slice(1)];
  // 列表页写「合计 / Total」；「订单总计 / Grand Total」在单号前面，说的是上一张
  if (!after.at(-1)?.length && before.every((l) => l.at(-1)?.rank === 1)) return list.map((n, i) => ({ no: n.no, totals: before[i]!.slice(-1) }));
  if (!before[0]?.length && after.every((l) => l.some((t) => t.rank > 1 || list.length === 1))) return list.map((n, i) => ({ no: n.no, totals: after[i]! }));
  return list.map((n) => ({ no: n.no, totals: null }));
}

type Found = { no: string; day?: string; totals: Total[] };

/** 粘贴的文字切成一张张订单卡。`unsure`：说不准是哪一单的有几张。 */
function readCards(raw: string): { found: Found[]; unsure: number } {
  const text = clean(raw);
  const every = [...text.matchAll(ORDER_NO)].map((m) => ({ no: m[0], at: m.index, end: m.index + m[0].length }));
  const numbers = every.filter((n) => !OTHER_ORDER.test(text.slice(Math.max(0, n.at - 60), n.at)));
  const placed = [...text.matchAll(PLACED)].filter((m) => !NOT_PLACED.test(text.slice(Math.max(0, m.index - 16), m.index))).map((m) => ({ at: m.index, end: m.index + m[0].length }));
  const totals = readTotals(text, [...every, ...placed].sort((a, b) => a.at - b.at));

  // 按「下单日期」切开：groups[i] 是第 i 个日期前面、上一个日期后面的单号，最后一组在最后一个日期后面
  const groups: No[][] = placed.map(() => []);
  groups.push([]);
  let g = 0;
  for (const n of numbers) {
    while (g < placed.length && placed[g]!.at < n.at) g++;
    groups[g]!.push(n);
  }
  let t = 0;
  /** 每个日期前面紧挨着的单号；中间夹着合计、列表页的按钮的，多半是上一张的 */
  const near = placed.map((p, i) => {
    const n = groups[i]!.at(-1);
    if (!n || p.at - n.end > FAR || !isClose(text.slice(n.end, p.at))) return null;
    while (t < totals.length && totals[t]!.at < n.end) t++;
    const total = t < totals.length && totals[t]!.at < p.at;
    return { n, total, plain: !total && !LIST_TAIL.test(text.slice(n.end, p.at)) };
  });
  let d = 0;
  const cards = placed.map((p, i): Card => {
    const after = groups[i + 1]!;
    const next = near[i + 1]?.plain;
    const own = new Set((next ? after.slice(0, -1) : after).map((n) => n.no));
    const n = after[0];
    while (d < totals.length && totals[d]!.at < p.at) d++;
    const doubt = Boolean(n) && d < totals.length && totals[d]!.rank > 1 && totals[d]!.at < n!.at && !LIST_TAIL.test(text.slice(n!.end, n!.end + FAR));
    return { at: p.at, start: p.at, day: dayAfter(text.slice(p.end, p.end + 80)), head: near[i]?.plain ? near[i]!.n : undefined, own, shared: Boolean(next) && !own.size, doubt };
  });
  const lead = groups[0]!;
  // 从头到尾都是「单号、日期」，中间却夹着合计或列表页的按钮：可能是没见过的排版，也可能是列表页掐头去尾，都不认
  const odd = lead.length === 1 && near.every(Boolean) && groups.slice(1, -1).every((l) => l.length === 1) && (near[0]?.total || (near.some((n) => !n!.plain) && !groups.at(-1)!.length));
  const from = lead.at(-2)?.at ?? -1;
  if (!odd) settle(cards, totals.some((x) => x.rank === 1 && x.at > from && x.at < (cards[0]?.head?.at ?? -1)));

  // 第一张前面剩下的；两张都能认领、又没定下来的单号不算
  const [first] = cards;
  const loose = lead.filter((n) => !(first?.head === n && (!first.no || first.start < first.at)));
  const stop = first ? (loose.length < lead.length ? first.head!.at : first.at) : Infinity;
  const undated = readUndated(loose, totals.filter((x) => x.at < stop));
  const found: Found[] = undated.flatMap((u) => (u.totals ? [{ no: u.no, totals: u.totals }] : []));
  let k = 0;
  let lost = 0;
  cards.forEach((c, i) => {
    // 到下一张开头为止；打印页里又写了别的单号的，到那个单号为止
    const other = c.start < c.at ? groups[i + 1]!.find((n) => n.no !== c.no)?.at : undefined;
    const end = Math.min(cards[i + 1]?.start ?? Infinity, other ?? Infinity);
    while (k < totals.length && totals[k]!.at < c.start) k++;
    const mine: Total[] = [];
    while (k < totals.length && totals[k]!.at < end) mine.push(totals[k++]!);
    if (c.no) found.push({ no: c.no, day: c.day, totals: mine });
    else if (c.day || mine.length) lost++;
  });
  const sure = new Set(found.map((f) => f.no));
  return { found, unsure: Math.max(lost, new Set(numbers.filter((n) => !sure.has(n.no)).map((n) => n.no)).size) };
}

export type PastedDay = { orderNo: string; day: string };
export type PasteReading = { orders: PastedOrder[]; /** 认出来的下单日期；同一单写了两个日期的说不准，不要 */ days: PastedDay[]; /** 说不准是哪一单的有几张 */ unsure: number };

export function readPaste(raw: string): PasteReading {
  const { found, unsure } = readCards(raw);
  const amounts = new Map<string, PastedAmount[]>();
  const days = new Map<string, Set<string>>();
  for (const f of found) {
    amounts.set(f.no, mergeAmounts(amounts.get(f.no) ?? [], best(f.totals)));
    if (f.day) days.set(f.no, (days.get(f.no) ?? new Set()).add(f.day));
  }
  return {
    orders: [...amounts].map(([orderNo, list]) => ({ orderNo, amounts: list })),
    days: [...days].flatMap(([orderNo, set]) => (set.size === 1 ? [{ orderNo, day: [...set][0]! }] : [])),
    unsure,
  };
}
export const readOrderPaste = (raw: string): PastedOrder[] => readPaste(raw).orders;
export const readOrderDays = (raw: string): PastedDay[] => readPaste(raw).days;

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
