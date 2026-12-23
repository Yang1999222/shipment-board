/**
 * v3 AI 小结（需求 R5.1）的纯函数：哪一份到点了、规则怎么写、模型写的数字对不对得上。
 * 数字全部由代码算好（SummaryFacts），模型只负责写成话；写了事实里没有的数就不用它的。
 */
import type { SummaryFacts, SummaryKind } from "../contracts/aiStock.ts";
import { toCents } from "./costing.ts";

/** 北京时间几点以后出小结 */
export const SUMMARY_HOUR = 8;
const DAY = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** 那天所在的 ISO 周：周一开头，跨年的周算到周四所在的那一年。 */
export function isoWeek(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  const thursday = new Date(t + (3 - ((new Date(t).getUTCDay() + 6) % 7)) * DAY);
  const year = thursday.getUTCFullYear();
  const n = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1;
  return `${year}-W${String(n).padStart(2, "0")}`;
}

export type SummarySlot = { kind: SummaryKind; period: string; from: string; to: string; day: string };

/** 现在该是哪一份：每日 = 今天这份（本期利润看昨天）；每周 = 上一个完整的周一到周日。 */
export function currentSlot(kind: SummaryKind, now: number): SummarySlot {
  const day = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
  if (kind === "daily") return { kind, period: day, from: addDays(day, -1), to: addDays(day, -1), day };
  const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  const from = addDays(monday, -7);
  return { kind, period: isoWeek(from), from, to: addDays(monday, -1), day };
}

/**
 * 到点了的：每天 8 点后出当天的，每周一 8 点后出上周的。关机错过几天，开机只补最近这一份：
 * 小结写的是「现在要处理什么」，补前几天的没有用，还要多花钱。每周的排在前面，首页最后看到的是当天的。
 */
export function dueSlots(now: number, on: { daily: boolean; weekly: boolean }): SummarySlot[] {
  const bj = new Date(now + 8 * 3_600_000);
  const early = bj.getUTCHours() < SUMMARY_HOUR;
  const out: SummarySlot[] = [];
  if (on.weekly && !(early && bj.getUTCDay() === 1)) out.push(currentSlot("weekly", now));
  if (on.daily && !early) out.push(currentSlot("daily", now));
  return out;
}

const md = (day: string) => `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;
/** 首页那张卡叫什么。早上 8 点前看到的是昨天那份，不能写成「今日」；每周的写的是上一周。 */
export const summaryName = (s: { kind: "daily" | "weekly"; period: string }, today: string) =>
  s.kind === "weekly" ? "上周" : s.period === today ? "今日" : md(s.period);
const yuan = (v: string) => {
  const c = toCents(v) ?? 0;
  const [i, f] = (Math.abs(c) / 100).toFixed(2).split(".");
  return `${c < 0 ? "−" : ""}¥${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
};

/** 金额那几句，永远由规则写。隐私设置不让发金额时，也由它补在模型写的后面。 */
export function moneyText(f: SummaryFacts): string {
  const p = f.profit;
  const change = f.capitalChange && toCents(f.capitalChange.amount);
  const out = [
    `占用资金 ${yuan(f.capital.total)}（在途 ${yuan(f.capital.transit)}、在仓 ${yuan(f.capital.warehouse)}、在手 ${yuan(f.capital.inhand)}）${change == null ? "" : change === 0 ? `，和 ${md(f.capitalChange!.since)} 一样` : `，比 ${md(f.capitalChange!.since)}${change > 0 ? "多" : "少"} ${yuan(f.capitalChange!.amount.replace("-", ""))}`}。${f.uncosted ? `另有 ${f.uncosted} 件没填成本，没算进去。` : ""}`,
    `${f.kind === "daily" ? "昨天" : `${md(f.from)}到 ${md(f.to)}`}卖出 ${p.sales} 笔${p.sales ? `，已实现利润 ${yuan(p.realized)}，预计还有 ${yuan(p.expected)}` : ""}${p.unknown ? `，另有 ${p.unknown} 笔没填成本、没算利润` : ""}。本月已实现 ${yuan(f.month.realized)}，预计还有 ${yuan(f.month.expected)}${f.month.unknown ? `，另有 ${f.month.unknown} 笔没填成本` : ""}。`,
  ];
  if (f.kind === "weekly" && f.topBrands.length) out.push(`赚得最多的品牌：${f.topBrands.map((b) => `${b.name} ${yuan(b.profit)}（${b.pieces} 件）`).join("、")}。`);
  return out.join("\n");
}

/** 规则模板：不靠模型也能看。 */
export function ruleText(f: SummaryFacts): string {
  const todo = f.todos.filter((t) => t.count);
  const top = f.kind === "daily" ? 2 : 5;
  const lines = [f.todoTotal ? `要处理 ${f.todoTotal} 件：${todo.map((t) => `${t.label} ${t.count}`).join("、")}。` : "没有要处理的。", moneyText(f)];
  if (f.unsold.count) {
    lines.push(`压货 ${f.unsold.count} 件，最久的：${f.unsold.top.slice(0, top).map((u) => `${u.title}（上架 ${u.days} 天，${u.conclusion}）`).join("、")}。`);
  } else if (f.kind === "weekly") lines.push("没有压货。");
  if (f.logistics.stale || f.logistics.flagged) {
    const list = f.logistics.top.slice(0, top).map((x) => `${x.title}（${x.days} 天没更新）`).join("、");
    lines.push(`物流异常：${[f.logistics.stale ? `${f.logistics.stale} 个包裹停更` : "", f.logistics.flagged ? `${f.logistics.flagged} 个有异常标记` : ""].filter(Boolean).join("，")}${list ? `。最久的：${list}` : ""}。`);
  } else if (f.kind === "weekly") lines.push("物流没有异常。");
  return lines.join("\n");
}

// ── 核对模型写的数字 ─────────────────────────────────────────────────────

const CN: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 「二十三」→ 23、「一千二百」→ 1200；认不出的返回 NaN。 */
export function chineseNumber(s: string): number {
  let total = 0;
  let section = 0;
  let digit = -1;
  for (const ch of s) {
    if (ch in CN) digit = CN[ch]!;
    else if (ch === "万" || ch === "亿") {
      total = (total + section + Math.max(0, digit)) * (ch === "万" ? 10_000 : 100_000_000);
      section = 0;
      digit = -1;
    } else {
      const unit = { 十: 10, 百: 100, 千: 1000 }[ch];
      if (!unit) return Number.NaN;
      section += (digit < 0 ? 1 : digit) * unit;
      digit = -1;
    }
  }
  return total + section + Math.max(0, digit);
}

const PIECE = "件|单|笔|票|个|款|条|次";
const MONEY_MARK = /[¥$€£]|元|块钱|人民币|CNY|RMB/i;

// ── 数字说的是哪一项 ──
// 光看「账上有没有这个数」不够：占用资金写成昨天赚的、压货件数写成卖出几笔，数都在账上，话是错的。
// 所以同一小句里离数字最近的那个词说的是哪一项，数字就得是那一项的。没有这类词的不管。

type Said<T> = readonly [RegExp, (f: SummaryFacts) => readonly T[]];
type Num = string | null | undefined;
const todoOf = (f: SummaryFacts, kind: string) => f.todos.filter((t) => t.kind === kind).map((t) => t.count);
const profitSaid = (which: readonly ("expected" | "realized")[]) => (f: SummaryFacts, when: string | null): Num[] => [
  ...(when === "month" ? [] : [...which.map((k) => f.profit[k]), ...(which.includes("realized") ? [negate(f.profit.loss)] : [])]),
  ...(when === "period" ? [] : which.map((k) => f.month[k])),
  ...(when === "month" ? [] : f.topBrands.map((b) => b.profit)),
];
const negate = (v: string) => (toCents(v) ? `-${v}` : v);

const COUNT_SAID: readonly Said<number>[] = [
  [/(?<![没未能])(?:卖出|卖了|卖掉|售出|成交)(?!的?[,、]?(?:还没|还未|待|没|未)发)/g, (f) => [f.profit.sales, f.profit.pieces, f.profit.returned, f.profit.unknown, ...f.topBrands.map((b) => b.pieces)]],
  [/(?:已卖出)?(?:还?[没未]|待)发货?/g, (f) => todoOf(f, "toship")],
  [/压货/g, (f) => [f.unsold.count, ...f.unsold.top.map((u) => u.pieces), ...todoOf(f, "unsold")]],
  [/停更|[没未]更新/g, (f) => [f.logistics.stale, ...todoOf(f, "stale")]],
  // v3.4.1「停更的 2 件和今明到货的 5 件」：到货不在表里时，5 会被算到停更头上
  [/(?:今明|今天|明天)?(?:到货|送达)/g, (f) => [...todoOf(f, "arriving"), ...todoOf(f, "check")]],
  [/[待没未]?验货|验收/g, (f) => todoOf(f, "check")],
  [/还?[没未]上架/g, (f) => todoOf(f, "unlisted")],
  [/退货|退回|退了/g, (f) => [f.profit.returned]],
  [/[没未]填成本|缺成本/g, (f) => [f.uncosted, f.profit.unknown, f.month.unknown]],
  [/[要待]处理/g, (f) => [f.todoTotal, ...f.todos.map((t) => t.count)]],
];
const DAY_SAID: readonly Said<number>[] = [
  [/停更|[没未]更新/g, (f) => f.logistics.top.map((x) => x.days)],
  [/上架|压货|[没未]卖出/g, (f) => f.unsold.top.flatMap((u) => [u.days, u.limit])],
];
const MONEY_SAID: readonly (readonly [RegExp, (f: SummaryFacts, when: string | null) => readonly Num[]])[] = [
  [/占用资金|占用|压着|压了/g, (f) => [f.capital.total, f.capitalChange?.amount]],
  [/在途/g, (f) => [f.capital.transit]],
  [/在仓/g, (f) => [f.capital.warehouse]],
  [/在手/g, (f) => [f.capital.inhand]],
  [/已实现的?(?:利润)?/g, profitSaid(["realized"])],
  [/预计的?(?:利润)?/g, profitSaid(["expected"])],
  [/(?:卖|卖出|卖掉|每)一?件[^¥\d]{0,4}亏(?:了|损|掉)?|[会要]亏(?:损|掉)?/g, (f) => f.unsold.top.map((u) => u.loss && negate(u.loss))],
  [/利润|赚|亏/g, profitSaid(["realized", "expected"])],
  [/收入|销售额|卖了|卖出/g, (f) => [f.profit.revenue]],
  [/挂牌价?|标价|现价/g, (f) => f.unsold.top.map((u) => u.listPrice)],
  [/参考价/g, (f) => f.unsold.top.map((u) => u.ref)],
  [/建议|降价|降到|清货|改到/g, (f) => f.unsold.top.map((u) => u.target)],
];

const BREAK = /[,。;、!?:()\n]/;
/** 同一小句里离数字最近的词；一样近时算前面的，前面几个词收在同一处时算最长的。 */
function nearest<R extends readonly [RegExp, unknown]>(rules: readonly R[], before: string, after: string): R | null {
  const left = before.slice(before.split("").findLastIndex((c) => BREAK.test(c)) + 1);
  const cut = after.search(BREAK);
  const right = cut < 0 ? after : after.slice(0, cut);
  const gap = (s: string) => s.replace(/\s/g, "").length;
  let best: { r: R; d: number; len: number } | null = null;
  for (const [side, text] of [["left", left], ["right", right]] as const) {
    for (const r of rules) {
      for (const m of text.matchAll(r[0])) {
        const d = side === "left" ? gap(text.slice(m.index + m[0].length)) : gap(text.slice(0, m.index)) + 0.5;
        if (!best || d < best.d || (d === best.d && m[0].length > best.len)) best = { r, d, len: m[0].length };
      }
    }
  }
  return best?.r ?? null;
}
/** 这句话说的是本月还是本期（昨天、上周）；没说是 null。 */
function whenSaid(before: string): "month" | "period" | null {
  const line = before.slice(Math.max(...["。", ";", "\n"].map((c) => before.lastIndexOf(c))) + 1);
  const [m, p] = [Math.max(line.lastIndexOf("本月"), line.lastIndexOf("这个月")), Math.max(...["昨天", "昨日", "上周", "上一周"].map((w) => line.lastIndexOf(w)))];
  return m < 0 && p < 0 ? null : m > p ? "month" : "period";
}

/**
 * 模型的正文能不能用：里面的件数、天数、金额必须在事实里有，种类对得上（件数不能拿天数充数），
 * 说的也是同一项（占用资金不能写成昨天赚的）。哪件货对哪个数不查，页面上有逐件的链接可以点。
 * 返回第一个对不上的地方；null = 都对得上。money = false：事实没给金额，正文出现金额就不行。
 */
export function ungroundedNumber(text: string, f: SummaryFacts, money: boolean): string | null {
  const counts = new Set<number>([
    f.todoTotal, ...f.todos.map((t) => t.count), f.uncosted, f.profit.sales, f.profit.pieces, f.profit.returned, f.profit.unknown, f.month.unknown,
    f.unsold.count, ...f.unsold.top.map((u) => u.pieces), f.logistics.stale, f.logistics.flagged, ...f.topBrands.map((b) => b.pieces),
  ]);
  const days = new Set<number>([...f.unsold.top.flatMap((u) => [u.days, u.limit]), ...f.logistics.top.map((x) => x.days)]);
  const amounts = new Set<number>();
  if (money) {
    const all = [...Object.values(f.capital), f.capitalChange?.amount, f.profit.expected, f.profit.realized, f.profit.revenue, f.month.expected, f.month.realized, ...f.unsold.top.flatMap((u) => [u.target, u.listPrice, u.ref, u.loss && negate(u.loss)]), ...f.topBrands.map((b) => b.profit)];
    for (const v of all) {
      const c = toCents(v);
      if (c != null) amounts.add(c);
    }
    // 退货亏的钱存的是正数，写成赚的不行
    amounts.add(-(toCents(f.profit.loss) ?? 0));
  }
  let t = text.normalize("NFKC").replace(/−/g, "-").replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  // 商品名、品牌名里的数字不是账上的数
  const names = [...f.unsold.top.map((u) => u.title), ...f.logistics.top.map((x) => x.title), ...f.topBrands.map((b) => b.name)].map((n) => n.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").trim()).filter((n) => n.length > 1);
  for (const n of names.filter((n) => /\D/.test(n)).sort((a, b) => b.length - a.length)) t = t.replaceAll(n, " ");
  if (!money && MONEY_MARK.test(t)) return MONEY_MARK.exec(t)![0];
  const dates = [f.day, f.from, f.to, f.capitalChange?.since].filter((d): d is string => Boolean(d));
  t = t.replace(/(?:(\d{4})\s*[-年/]\s*)?(\d{1,2})\s*(?:[-/]|月)\s*(\d{1,2})(?:\s*日)?(?!\d)/g, (all, y: string | undefined, m: string, d: string) => (dates.some((x) => (!y || x.startsWith(y)) && Number(x.slice(5, 7)) === Number(m) && Number(x.slice(8)) === Number(d)) ? " " : all));
  t = t.replace(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月(?:份)?(?!\s*\d)/g, (all, y: string | undefined, m: string) => (dates.some((x) => (!y || x.startsWith(y)) && Number(x.slice(5, 7)) === Number(m)) ? " " : all));
  if (f.kind === "weekly") t = t.replaceAll(f.period, " ").replace(new RegExp(`第\\s*0?${Number(f.period.slice(-2))}\\s*周`, "g"), " ");
  // 行首的「1. 」是列表序号
  t = t.replace(/^\s*\d{1,2}[.、)]\s+/gm, "");
  if (/百分之|[零〇一二两三四五六七八九十]成/.test(t)) return "百分比";
  t = t.replace(/(?<![\d.]\s?)[零〇一二两三四五六七八九十百千万亿]+(?=\s*(?:多|余|来)?\s*(?:件|单|笔|票|个|款|元|块钱|天))/g, (s) => (s === "一" ? s : String(chineseNumber(s))));

  // 写到分，或者四舍五入到元；账上是负的，前面得写明是亏或者少了；写了亏、少，账上就得是负的
  const near = (n: number, before: string, from: Iterable<number>) => {
    const hit = [...from].filter((c) => Math.abs(c) === Math.round(n * 100) || Math.round(Math.abs(c) / 100) * 100 === Math.round(n * 100));
    if (/(?:亏(?:了|损|掉)?|(?<!至)[少减]少?了?|(?<![\d.\s])\s*-)\s*[¥$€£]?\s*$/.test(before)) return hit.some((c) => c < 0);
    return hit.some((c) => c >= 0) || (hit.length > 0 && /[亏负损少减降-]/.test(before.slice(-14)));
  };
  const re = new RegExp(`([¥$€£]\\s*[-−]?\\s*)?(\\d+(?:\\.\\d+)?)\\s*(万|千|%)?\\s*(元|块钱|人民币|CNY|RMB|${PIECE}|天|小时)?`, "gi");
  for (const m of t.matchAll(re)) {
    const [whole, sign, digits, scale, unit = ""] = m as unknown as [string, string | undefined, string, string | undefined, string | undefined];
    const n = Number(digits);
    const text = t.slice(0, m.index);
    const before = text + (sign ?? "");
    const after = t.slice(m.index + whole.length);
    if (scale === "%") return whole.trim();
    // 没写单位、带小数点的也是钱
    const isMoney = Boolean(sign) || /^(元|块钱|人民币|CNY|RMB)$/i.test(unit) || /(?:CNY|RMB|人民币)\s*[-−]?\s*$/i.test(before) || (!unit && !scale && digits.includes("."));
    const said = () => {
      const r = nearest(MONEY_SAID, text, after);
      return r ? new Set(r[1](f, whenSaid(text)).map((v) => toCents(v)).filter((c): c is number => c != null)) : amounts;
    };
    const saidOf = (rules: readonly Said<number>[], all: ReadonlySet<number>) => {
      const r = nearest(rules, text, after);
      return r ? all.has(n) && r[1](f).includes(n) : all.has(n);
    };
    let ok: boolean;
    if (scale) {
      // 「1.2 万」：按它写的位数四舍五入后要一样
      const one = scale === "万" ? 1_000_000 : 100_000;
      const p = digits.split(".")[1]?.length ?? 0;
      ok = money && !new RegExp(`^(${PIECE}|天|小时)$`).test(unit) && [...said()].some((c) => (Math.abs(c) / one).toFixed(p) === n.toFixed(p));
    } else if (isMoney) ok = money && near(n, before, said());
    else if (new RegExp(`^(${PIECE})$`).test(unit)) ok = saidOf(COUNT_SAID, counts);
    else if (unit === "天") ok = saidOf(DAY_SAID, days);
    else if (unit === "小时") ok = n === 48; // 停更的定义
    else ok = counts.has(n) || days.has(n) || near(n, before, amounts);
    if (!ok) return whole.trim();
  }
  return null;
}

/**
 * 模型写的压货做法和算好的结论对不对得上：先别降的不能写成降价、清货，没到清货线的不能写清货。
 * 一句里点了名的只看那几件，没点名的看全部；有一件说得通就算对。返回写错的那个词。
 */
export function wrongAdvice(text: string, f: SummaryFacts): string | null {
  const top = f.unsold.top;
  if (!top.length) return null;
  for (const line of text.split(/[。；;！!\n]/)) {
    const named = top.filter((u) => u.title && line.includes(u.title));
    const about = named.length ? named : top;
    let rest = line;
    for (const u of named) rest = rest.replaceAll(u.title, " ");
    for (const m of rest.matchAll(/降价|降到|降低?价格|清货|清仓|甩卖|打折/g)) {
      if (/(?:别|不要|不用|不必|不能|不该|不宜|不建议|不需要|没必要|没有必要|无需|暂不|先不|没到|不再)[^，,、]{0,4}$|不$/.test(rest.slice(0, m.index))) continue;
      if (!about.some((u) => u.action === "clear" || (u.action === "cut" && !/清|甩/.test(m[0])))) return m[0];
    }
  }
  return null;
}
