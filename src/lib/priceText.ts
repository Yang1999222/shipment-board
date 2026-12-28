/**
 * 一段字里的价格：是多少、哪种货币（v2.12.0；v3.12.0 从 fxCalc.ts 拆出来，会认单独一个「¥」和欧洲写法）。
 * 计算器粘贴、表格导入都用它。
 */
import currencyData from "../fx/assets/currencies.json";

const CODES = currencyData.currencies.map((c) => c.code).join("|");

/**
 * 货币标记 → 币种。按顺序认，长的在前：「JP¥」先于「¥」、「HK$」先于「$」、「美元」先于「元」。
 * 单独的「¥ / ￥」人民币和日元都用，这里不猜（code 为 null），由 readPrice 看上下文。
 */
const CURRENCY_TOKENS: { re: RegExp; code: string | null }[] = [
  { re: /JP\s?[¥￥]|J[¥￥]|円|日元|日币|日圆|\byen\b/i, code: "JPY" },
  { re: /CN\s?[¥￥]|RMB|人民币|\byuan\b/i, code: "CNY" },
  { re: /US\s?\$|美元|美金/i, code: "USD" },
  { re: /HK\s?\$|港币|港元/i, code: "HKD" },
  { re: /NT\s?\$|台币/i, code: "TWD" },
  { re: /MOP\s?\$|澳门元/i, code: "MOP" },
  { re: /NZ\s?\$|新西兰元/i, code: "NZD" },
  { re: /AU?\s?\$|澳元/i, code: "AUD" },
  { re: /CA?\s?\$|加元/i, code: "CAD" },
  { re: /S\s?\$|新加坡元/i, code: "SGD" },
  { re: /R\$/, code: "BRL" },
  { re: /MX\s?\$|Mex\$/i, code: "MXN" },
  { re: /€|欧元|\beuros?\b/i, code: "EUR" },
  { re: /£|英镑/, code: "GBP" },
  { re: /₩|韩元/, code: "KRW" },
  { re: /฿|泰铢/, code: "THB" },
  { re: /₫/, code: "VND" },
  { re: /₱/, code: "PHP" },
  { re: /₽/, code: "RUB" },
  { re: /₺/, code: "TRY" },
  { re: /₹/, code: "INR" },
  { re: /瑞士法郎|瑞郎/, code: "CHF" },
  { re: /(?<![A-Za-z])RM(?=\s?\d)|林吉特/, code: "MYR" },
  { re: /(?<![A-Za-z])Rp\.?(?=\s?\d)|印尼盾/, code: "IDR" },
  { re: /元/, code: "CNY" },
  { re: /\$/, code: "USD" },
  { re: /[¥￥]/, code: null },
];
const CODE_WORD = new RegExp(`(?<![A-Za-z])(${CODES})(?![A-Za-z])`, "i");

/** 货币符号和代码：粘贴时去掉，也用来认「哪个数字是价格」。 */
const CURRENCY_MARK = new RegExp([...CURRENCY_TOKENS.map((t) => t.re.source), `(?<![A-Za-z])(?:${CODES}|RMB)(?![A-Za-z])`].join("|"), "gi");

/** 全角的数字和标点、不换行空格 → 平常的写法 */
const halfWidth = (text: string) =>
  text
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[，]/g, ",")
    .replace(/[．]/g, ".")
    .replace(/[\u00a0\u2009\u202f]/g, " ");

/**
 * 金额里写的币种：「JP¥5,205」→ JPY、「US$12」→ USD、「5,205円」→ JPY、「EUR 9.90」→ EUR。
 * 先认三位代码，再认符号。只有「¥ 1,980」这种认不出是人民币还是日元：返回 null。
 */
export function detectCurrency(text: string): string | null {
  const t = halfWidth(text);
  const word = CODE_WORD.exec(t);
  if (word) return word[1]!.toUpperCase();
  for (const { re, code } of CURRENCY_TOKENS) if (re.test(t)) return code;
  return null;
}

/** 输入框里敲的内容带了货币标记：认出币种、把标记去掉（「JP¥5,205」→ JPY + 「5,205」）。没有标记 → null。 */
export function splitCurrencyInput(raw: string): { code: string | null; expr: string } | null {
  CURRENCY_MARK.lastIndex = 0;
  if (!CURRENCY_MARK.test(raw)) return null;
  const code = detectCurrency(raw);
  const expr = raw.replace(CURRENCY_MARK, "").replace(/\s+/g, "");
  return { code, expr };
}

const MARK_END = new RegExp(`(?:${CURRENCY_MARK.source})$`, "i");
/** 写在数字后面的：文字和代码（「3,480円」「59.97 USD」），还有欧洲写法的「19,99 €」；¥ $ 是写在前面的。「2 €19.99」的 € 是后面那个数的。 */
const MARK_START = new RegExp(
  `^(?:円|元|日元|日币|日圆|人民币|美元|美金|港币|港元|台币|澳元|加元|新加坡元|欧元|英镑|韩元|泰铢|euros?\\b|yen\\b|[€₫₽₺](?!\\d)|(?:${CODES}|RMB)(?![A-Za-z]))`,
  "i",
);
const DATE = /\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/;
/** 欧式 1.234,56 · 印度 1,23,456 · 带千分位 1,234,567.89 · 欧式小数 19,99 · 普通 1980 / 19.99 */
const NUMBER = /\d{1,3}(?:\.\d{3})+,\d{1,2}(?!\d)|\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?(?![\d,])|\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+,\d{1,2}(?![\d,])|\d+(?:\.\d+)?/g;

/** 「19,99」「1.234,56」的逗号是小数点：换成平常的写法。「1,980」的不动。 */
export function decimalCommas(text: string): string {
  return text.replace(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d+),(\d{1,2})(?![\d,.])/g, (_, whole: string, cents: string) => `${whole.replace(/\./g, "")}.${cents}`);
}

/** priced：旁边写着币种。没有哪种价格有三位小数，「1.980 €」就是一千九百八。 */
function plainNumber(raw: string, priced = false): string {
  if (priced && /^\d{1,3}(?:\.\d{3})+$/.test(raw)) return raw.replace(/\./g, "");
  return decimalCommas(raw).replace(/,/g, "");
}

/** 美亚的分是小字，复制出来断开了：「$19 99」→「$19.99」；法国的千分位是空格：「1 234,56」→「1234,56」。 */
const joinPieces = (t: string) =>
  t.replace(/([$€£]\s?\d[\d,]{0,12})\.?\s+(\d{2})(?=\s*(?:$|\n))/, "$1.$2").replace(/(?<![\d.,])\d{1,3}(?: \d{3}){1,4}(?=,\d{2}(?!\d))/g, (n) => n.replace(/ /g, ""));

type Found = { expr: string; /** 价格旁边写的币种；别处写的、没写的是 null */ mark: string | null; marked: boolean };

/**
 * - 本身就是金额或算式（「¥1,980」「１９８０×３」「¥1,980 x 2」）：去掉货币符号和千分位，原样留下。
 * - 夹着文字（「数量 2 ¥1,980」「税込 ¥12,980（税抜 ¥11,800）」「2026-12-08 ¥1,980」）：
 *   只取一个价格：先找带货币符号的，没有就取第一个数字；日期不算。
 *   不再把几个数字拼成一串（以前会得到 21980 这种错数）。
 */
function findPrice(text: string): Found | null {
  const t = joinPieces(halfWidth(text).trim());
  const spaced = t.replace(CURRENCY_MARK, " ");
  const priced = spaced !== t;
  const bare = spaced.replace(/\s+/g, "");
  // 两个数中间没有运算符（「$19.99$19.99」）的不是算式
  if (!DATE.test(t) && /\d/.test(bare) && !/[\d.)%]\s+[\d.(]/.test(spaced) && /^[0-9.,+\-*/×÷−()%（）＋－％xX]+$/.test(bare)) {
    const expr = bare.replace(NUMBER, (n) => plainNumber(n, priced)).replace(/(?<=[\d)])[xX](?=[\d(])/g, "×");
    if (!/[xX,]/.test(expr)) return { expr, mark: priced ? detectCurrency(t) : null, marked: priced };
  }
  const masked = t.replace(new RegExp(DATE.source, "g"), (d) => " ".repeat(d.length));
  let first: string | null = null;
  for (const m of masked.matchAll(NUMBER)) {
    first ??= m[0];
    const before = MARK_END.exec(masked.slice(Math.max(0, m.index - 6), m.index).trimEnd())?.[0];
    const after = MARK_START.exec(masked.slice(m.index + m[0].length, m.index + m[0].length + 6).trimStart())?.[0];
    // 「¥5,205 JPY」：前面那个分不清时看后面的
    if (before || after) return { expr: plainNumber(m[0], true), mark: (before && detectCurrency(before)) || (after && detectCurrency(after)) || null, marked: true };
  }
  return first === null ? null : { expr: plainNumber(first), mark: null, marked: false };
}

/** 粘贴进来的价格 → 计算器能用的算式；认不出数字时是空串。 */
export const cleanPastedAmount = (text: string): string => findPrice(text)?.expr ?? "";

export type PastedPrice = {
  /** 能直接算的金额或算式 */
  expr: string;
  /** 哪种货币；一点线索都没有是 null */
  code: string | null;
  /** 猜的才有：也可能是这一种（单独一个「¥」，日元和人民币都用） */
  other: "CNY" | "JPY" | null;
};

/** 假名，和只有日文才这么写的字 */
const JAPAN = /[\u3041-\u30fa価込売円]|税抜|税別|送料|amazon\.co\.jp|rakuten|mercari/i;
const CHINA = /淘宝|天猫|京东|拼多多|闲鱼|抖音|小红书|券后|到手|包邮|优惠|满减|原价|现价|运费|taobao|tmall|jd\.com/i;
const EUROPE = /MwSt|inkl\.|zzgl\.|\bTTC\b|\bIVA\b/;

/**
 * 粘贴进来的一段字 → 多少钱、哪种货币。
 * 币种先看价格旁边写的，再看整段里写的，再看是哪国的话；只有一个「¥」时：
 * 带角分的是人民币（日元没有小数），「1,980」这样带千分位的先当日元，剩下的保持现在选的（now），都写明是猜的。
 */
export function readPrice(text: string, now: string): PastedPrice | null {
  const hit = findPrice(text);
  if (!hit?.expr) return null;
  const sure = (code: string | null): PastedPrice => ({ expr: hit.expr, code, other: null });
  const mark = hit.mark ?? (hit.marked ? null : detectCurrency(text));
  if (mark) return sure(mark);
  if (JAPAN.test(text)) return sure("JPY");
  if (CHINA.test(text)) return sure("CNY");
  if (!/[¥￥]/.test(text)) return sure(EUROPE.test(text) ? "EUR" : null);
  if (/\.\d/.test(hit.expr)) return sure("CNY");
  const yen = now === "CNY" ? /\d,\d{3}/.test(halfWidth(text)) : true;
  return yen ? { expr: hit.expr, code: "JPY", other: "CNY" } : { expr: hit.expr, code: "CNY", other: "JPY" };
}
