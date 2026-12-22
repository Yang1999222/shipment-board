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
    lines.push(`压货 ${f.unsold.count} 件，最久的：${f.unsold.top.slice(0, top).map((u) => `${u.title}（上架 ${u.days} 天，建议${u.action === "clear" ? "清货" : "降价"}${u.target ? `到 ${yuan(u.target)}` : ""}${u.belowBreakEven ? "，会亏" : ""}）`).join("、")}。`);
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

/**
 * 模型的正文能不能用：里面的件数、天数、金额必须在事实里有，而且种类对得上（件数不能拿天数充数）。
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
    const all = [...Object.values(f.capital), f.capitalChange?.amount, f.profit.expected, f.profit.realized, f.profit.revenue, f.month.expected, f.month.realized, ...f.unsold.top.map((u) => u.target), ...f.topBrands.map((b) => b.profit)];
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

  // 写到分，或者四舍五入到元；账上是负的，前面得写明是亏或者少了
  const near = (n: number, before: string) => {
    const hit = [...amounts].filter((c) => Math.abs(c) === Math.round(n * 100) || Math.round(Math.abs(c) / 100) * 100 === Math.round(n * 100));
    return hit.some((c) => c >= 0) || (hit.length > 0 && /[亏负损少减降-]/.test(before.slice(-14)));
  };
  const re = new RegExp(`([¥$€£]\\s*[-−]?\\s*)?(\\d+(?:\\.\\d+)?)\\s*(万|千|%)?\\s*(元|块钱|人民币|CNY|RMB|${PIECE}|天|小时)?`, "gi");
  for (const m of t.matchAll(re)) {
    const [whole, sign, digits, scale, unit = ""] = m as unknown as [string, string | undefined, string, string | undefined, string | undefined];
    const n = Number(digits);
    const before = t.slice(0, m.index) + (sign ?? "");
    if (scale === "%") return whole.trim();
    const isMoney = Boolean(sign) || /^(元|块钱|人民币|CNY|RMB)$/i.test(unit) || /(?:CNY|RMB|人民币)\s*[-−]?\s*$/i.test(before);
    let ok: boolean;
    if (scale) {
      // 「1.2 万」：按它写的位数四舍五入后要一样
      const one = scale === "万" ? 1_000_000 : 100_000;
      const p = digits.split(".")[1]?.length ?? 0;
      ok = money && !new RegExp(`^(${PIECE}|天|小时)$`).test(unit) && [...amounts].some((c) => (Math.abs(c) / one).toFixed(p) === n.toFixed(p));
    } else if (isMoney) ok = money && near(n, before);
    else if (new RegExp(`^(${PIECE})$`).test(unit)) ok = counts.has(n);
    else if (unit === "天") ok = days.has(n);
    else if (unit === "小时") ok = n === 48; // 停更的定义
    else ok = counts.has(n) || days.has(n) || near(n, before);
    if (!ok) return whole.trim();
  }
  return null;
}
