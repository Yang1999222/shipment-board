/** 从邮件 / 粘贴文本里读实付的合计，认欧洲写法（1.299,00 €）和英美写法（$1,299.00）。 */

import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";

export type ParsedMoney = { amount: number; currency: string };

const SYMBOL_CURRENCY: Record<string, string> = {
  "€": "EUR", EUR: "EUR", "£": "GBP", GBP: "GBP", $: "USD", US$: "USD", USD: "USD",
  "¥": "JPY", "￥": "JPY", "JP¥": "JPY", 円: "JPY", JPY: "JPY", CNY: "CNY", RMB: "CNY", 元: "CNY", HKD: "HKD", HK$: "HKD",
};

/**
 * 「1,299.00」「1.299,00」「49,99」「8,909」→ 数。
 * 两种分隔符都有时最后一个是小数点；只有一个时，后面正好三位算千分位。
 */
export function parseMoneyNumber(raw: string): number | null {
  const s = raw.replace(/[\s\u00a0']/g, "");
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  let plain = s;
  if (comma >= 0 && dot >= 0) {
    plain = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (comma >= 0 || dot >= 0) {
    const sep = comma >= 0 ? "," : ".";
    const groups = s.split(sep);
    const thousands = groups.slice(1).every((g) => g.length === 3) && groups[0]!.length <= 3 && groups[0] !== "0";
    plain = thousands ? groups.join("") : groups.length === 2 ? groups.join(".") : "";
  }
  const n = Number(plain);
  return plain && Number.isFinite(n) ? n : null;
}

const CUR = "(?:JP¥|US\\$|HK\\$|JPY|EUR|GBP|USD|CNY|RMB|HKD|[€£$¥￥])";
const NUM = "(\\d[\\d.,]*\\d|\\d)";
/** 一个金额。四个组：前面的币种、数、数、后面的币种，交给 moneyIn 读 */
export const MONEY = `(?:(${CUR})\\s*${NUM}|${NUM}\\s*(${CUR}|円|元))`;

/**
 * 金额前面的字说的是什么钱。同一个位置排前面的先认：「Total estimated refund」是退款，不是合计。
 * grand / order / total 三档都是合计，越靠前越可信。
 */
const LABELS = [
  ["refund", "(?:Total |Estimated ){0,3}refund(?:ed)?(?: (?:sub)?total| amount)?|(?:Voraussichtliche |Geschätzte )?(?:Gesamt|Rück)?erstattung(?:sbetrag|ssumme)?|返金(?:合計|総額|予定額|金額|額)?|(?:预计)?退款(?:总额|金额|合计|总计)?"],
  ["subtotal", "(?:Grand |Order |Items? |Item\\(s\\) )?Sub-?total|Items? total|Zwischensumme|Summe der Artikel|(?:商品)?小[計计]|商品(?:合[計计]|总价|总额|金额)"],
  ["deposit", "Import fees? deposit|(?:Anzahlung|Vorauszahlung)(?: für| der)? (?:Import|Einfuhr)gebühren|(?:Import|Einfuhr)gebühren(?:[- ]?(?:Vorauszahlung|Anzahlung|vorauszahlung|anzahlung))?|輸入税等前払金|进口(?:费用?|税费)(?:押金|预付款?)?"],
  ["gift", "Gift cards?(?: amount| balance)?|(?:Amazon )?Geschenkgutscheine?|(?:Amazon)?ギフト(?:券|カード)(?:の利用|利用額)?|礼品卡(?:金额|余额|抵扣)?"],
  ["estimate", "(?:Total estimated|Estimated total)(?: (?:amount|cost|price|payment|charge|total))?|Voraussichtlicher? Gesamt(?:betrag|summe)|预计(?:总额|总价|合计|总计)"],
  ["grand", "Grand total|Gesamtsumme(?: der Bestellung)?|Endbetrag(?: inkl\\. (?:USt|MwSt)\\.?)?|ご?請求(?:金)?額|お?支払い?(?:合計|総額|金額)|实付(?:款|金额|总额)|应付(?:总额|金额)|(?:支付|付款)金额"],
  ["order", "Order total|Total for this order|Gesamtbetrag(?: der Bestellung)?|ご?注文合計|订单(?:总计|总额|总价|合计|金额)"],
  ["total", "Total|Summe|Gesamt(?:preis)?|(?<!节省|节省的|运费|送料|优惠|ポイント|积分|税金|预计)(?:合計|合计|総額|总额|总计|总价)|(?<!优惠|申报|保险|运费|税费|押金|退货|单品)金额"],
] as const;
type Kind = (typeof LABELS)[number][0];
/** 名目后面的空格一次吃完，不回头重试（(?![ \t])），长文字也不慢 */
const MARKS = new RegExp(`(?<![A-Za-z0-9-])(?:${LABELS.map(([k, words]) => `(?<${k}>${words})`).join("|")})[ \\t]*(?![ \\t])(?:\\([^()\\n]{0,30}\\))?[\\s:]{0,40}([-−])?[ \\t]*${MONEY}`, "giu");
/** 紧接着又是单独一行金额：名目排一列、金额排一列的表 */
export const NEXT_MONEY = new RegExp(`^[ \\t]*\\n\\s*${MONEY}[ \\t]*(?:\\n|$)`, "i");
/** 合计前面不远处有这些词，说的是退款、预授权，或只是一部分。 */
const NOT_PAID = /refund|pre-?authori[sz]|erstattung|gutschrift|返金|返品|仮売上|退款|退货|预授权/i;
const PART = /(?:sub|before|items?|shipping|postage|savings|tax|vat|points)[ \t]*$/i;
/** 标题说这封是退款、退货、取消的，里面的钱都不是付款。 */
const NOT_PAID_MAIL = /\brefund|\breturns?\b|\bcancell?(?:ed|ation)|erstattung|gutschrift|rücksend|rückgabe|retoure|storn|返金|返品|キャンセル|退款|退货|取消/i;

/** MONEY 抓到的四个组 → 金额；看不懂的、日元写了小数的不算。loose：只写了 ¥ 或 $ */
export function moneyIn(groups: readonly (string | undefined)[]): (ParsedMoney & { loose: boolean }) | null {
  const [c1, n1, n2, c2] = groups;
  const sign = (c1 ?? c2)!.toUpperCase();
  const amount = parseMoneyNumber((n1 ?? n2)!);
  const currency = SYMBOL_CURRENCY[sign];
  if (amount === null || !currency || (currency === "JPY" && !Number.isInteger(amount))) return null;
  return { amount, currency, loose: sign === "¥" || sign === "$" };
}

type Mark = ParsedMoney & { kind: Kind; at: number; /** 只写了 ¥ 或 $，看不出是哪国的 */ loose: boolean };
/** 可能是实付、但说不准的金额，给人看着选。 */
export type MoneyHint = ParsedMoney & { what: string };
export type MoneyReading = {
  /** 用户实付的整笔；拿不准是 null */
  paid: ParsedMoney | null;
  /** 只写了 ¥ 或 $ */
  loose: boolean;
  maybe: MoneyHint[];
};
const NONE: MoneyReading = { paid: null, loose: false, maybe: [] };

/** 「EUR -5,00」写成「-EUR 5,00」；「24,90 EUR - 2 Artikel」的 EUR 是前面那个数的，横线不是减号 */
const clean = (text: string) =>
  text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/https?:\/\/\S+/gi, " ").replace(/[^\S\n]/g, " ").replace(/(?<!\d {0,3})(EUR|€) ?([-−]) ?(?=\d)/g, "$2$1 ");

function marksOf(text: string): Mark[] {
  const out: Mark[] = [];
  for (const m of text.matchAll(MARKS)) {
    const kind = LABELS.find(([k]) => m.groups![k])![0];
    const [minus, ...sum] = m.slice(-5);
    const money = moneyIn(sum);
    if (!money) continue;
    if (minus && kind !== "gift") continue;
    // 名目排一列、金额排一列的表，分不清哪个金额是哪一项的
    if (NEXT_MONEY.test(text.slice(m.index + m[0].length))) continue;
    const before = text.slice(Math.max(0, m.index - 60), m.index);
    if (RANKS.includes(kind) && (PART.test(before) || NOT_PAID.test(before))) continue;
    out.push({ kind, at: m.index, ...money });
  }
  return out;
}

const RANKS: readonly Kind[] = ["grand", "order", "total"];
const same = (a: ParsedMoney, b: ParsedMoney) => a.currency === b.currency && Math.abs(a.amount - b.amount) < 0.005;
const distinct = <T extends ParsedMoney>(list: T[]) => list.filter((a, i) => list.findIndex((b) => same(a, b)) === i);
const plus = (a: ParsedMoney, b: ParsedMoney): ParsedMoney => ({ amount: Math.round((a.amount + b.amount) * 100) / 100, currency: a.currency });
const bare = ({ amount, currency }: ParsedMoney): ParsedMoney => ({ amount, currency });

/**
 * 一单的几个金额里哪个是实付：
 * 1. 取最可信的那一档合计（请款额 > 订单合计 > 合计）；同一档有几个不同的，只有正好等于「小计 + 进口费押金」的那个算数。
 * 2. 合计和小计一样、另外还有进口费押金：看不出押金算没算进去，不定。
 * 3. 用了礼品卡：合计已经减掉一部分，不是货款全额，不定。
 * 4. 有一档合计是 0（全用积分或余额付的）：不定。
 * 5. 「预计合计」要能和小计、押金对上才算。没有合计、只有小计的，不定。
 */
function settle(marks: Mark[]): MoneyReading {
  if (marks.some((m) => m.kind === "refund")) return NONE;
  const pick = (k: Kind) => distinct(marks.filter((m) => m.kind === k && m.amount > 0));
  const [sub, otherSub] = pick("subtotal");
  const deposit = pick("deposit")[0];
  const withDeposit = sub && !otherSub && deposit && deposit.currency === sub.currency ? plus(sub, deposit) : null;
  const gift = pick("gift")[0];
  const rank = RANKS.find((k) => pick(k).length);
  const totals = rank ? pick(rank) : [];
  const hints = (...list: (MoneyHint | null | undefined | false)[]): MoneyReading => ({ ...NONE, maybe: distinct(list.filter((x): x is MoneyHint => Boolean(x))).slice(0, 3) });
  const sum: MoneyHint | null = withDeposit && { ...withDeposit, what: "小计加进口费押金" };

  const total = totals.length === 1 ? totals[0]! : withDeposit ? totals.find((t) => same(t, withDeposit)) : undefined;
  if (total) {
    if (marks.some((m) => RANKS.includes(m.kind) && !m.amount)) return hints({ ...bare(total), what: "合计，但实付写的是 0" });
    if (gift && gift.currency === total.currency) return hints({ ...plus(total, gift), what: "合计加回礼品卡" }, { ...bare(total), what: "合计，已减掉礼品卡" });
    if (withDeposit && same(total, sub!)) return hints(sum, { ...bare(total), what: "合计" });
    return { paid: bare(total), loose: total.loose, maybe: [] };
  }
  if (totals.length) return hints(...totals.map((t) => ({ ...bare(t), what: "合计" })));

  const estimates = pick("estimate");
  const estimate = estimates.length === 1 ? estimates[0]! : null;
  const least = withDeposit ?? (deposit ? null : sub);
  if (estimate && least && !gift && estimate.currency === least.currency && estimate.amount >= least.amount - 0.02) return { paid: bare(estimate), loose: estimate.loose, maybe: [] };
  return hints(...estimates.map((e) => ({ ...bare(e), what: "预计合计" })), sum, sub && !otherSub && !deposit && { ...bare(sub), what: "小计，可能没含运费" });
}

const ORDER_NO = /(?<![\dA-Z-])(?:\d{3}|D\d{2})-\d{7}-\d{7}(?![\d-])/g;

/**
 * 一封信里有几个订单：每个订单各有自己的合计才分得开。
 * 合计写在单号后面或前面都有，两种读法都凑得齐又不一样，就都不算。最后那个「全部合计」认得出来，不算给最后一单。
 */
function split(marks: Mark[], numbers: { no: string; at: number }[]): Map<string, Mark[]> | null {
  const all = [...new Set(numbers.map((n) => n.no))];
  const readings = [(m: Mark) => numbers.findLast((n) => n.at < m.at), (m: Mark) => numbers.find((n) => n.at > m.at)].map((ownerOf) => {
    const own = new Map<string, Mark[]>(all.map((no) => [no, []]));
    for (const m of marks) own.get(ownerOf(m)?.no ?? "")?.push(m);
    for (const kind of RANKS) {
      const totals = all.map((no) => distinct(own.get(no)!.filter((m) => m.kind === kind)));
      if (totals.some((t) => !t.length || t.length > 2)) continue;
      const single = totals.map((t, i) => {
        if (t.length === 1) return t[0]!;
        const rest = totals.filter((_, j) => j !== i);
        if (rest.some((r) => r.length > 1)) return null;
        const others = rest.reduce((n, r) => n + r[0]!.amount, 0);
        const [a, b] = t as [Mark, Mark];
        return Math.abs(a.amount + others - b.amount) < 0.005 ? a : Math.abs(b.amount + others - a.amount) < 0.005 ? b : null;
      });
      if (single.some((s) => !s)) continue;
      return new Map(all.map((no, i) => [no, [...own.get(no)!.filter((m) => !RANKS.includes(m.kind)), single[i]!]]));
    }
    return null;
  });
  const [after, before] = readings;
  if (!after || !before) return after ?? before ?? null;
  const total = (r: Map<string, Mark[]>, no: string) => r.get(no)!.find((m) => RANKS.includes(m.kind))!;
  return all.every((no) => same(total(after, no), total(before, no))) ? after : null;
}

/** 一封信里每个订单实付多少，键是亚马逊订单号；信里没有亚马逊订单号时只有一个空键。 */
export function readMailMoney(mail: { subject?: string | null; body?: string | null }): Map<string, MoneyReading> {
  const subject = calmSubject(mail.subject);
  // 标题里只取单号：标题常带商品名，字面上的「退款」「合计」会认错
  const text = clean(`${(subject.match(ORDER_NO) ?? []).join(" ")}\n${mail.body ?? ""}`);
  const numbers = [...text.matchAll(ORDER_NO)].map((m) => ({ no: m[0], at: m.index }));
  const all = [...new Set(numbers.map((n) => n.no))];
  const keys = all.length ? all : [""];
  const marks = NOT_PAID_MAIL.test(subjectFrame(subject)) ? [] : marksOf(text);
  if (marks.some((m) => m.kind === "refund")) return new Map(keys.map((k) => [k, NONE]));
  if (keys.length === 1) return new Map([[keys[0]!, settle(marks)]]);
  const own = split(marks, numbers);
  return new Map(keys.map((k) => [k, own ? settle(own.get(k)!) : NONE]));
}

/** 一段文字里的实付合计；退款、小计、税前都不算，几个合计对不上就不给。 */
export function findTotalAmount(text: string): ParsedMoney | null {
  return settle(marksOf(clean(text))).paid;
}

const LINE = new RegExp(`^${MONEY}$`, "i");
const LINE_START = new RegExp(`^${MONEY}(?![\\d.,])`, "i");

/** 整行就是一个带币种的金额；`more` = 金额后面还可以接别的字。 */
export function readMoneyLine(line: string, more = false): ParsedMoney | null {
  const m = (more ? LINE_START : LINE).exec(line.trim());
  if (!m) return null;
  const amount = parseMoneyNumber((m[2] ?? m[3])!);
  const currency = SYMBOL_CURRENCY[(m[1] ?? m[4])!.toUpperCase()];
  return amount !== null && currency ? { amount, currency } : null;
}
