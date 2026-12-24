/**
 * 汇率计算器的纯逻辑：算式 → 折扣 / 税 → 各币种金额，外加刷卡手续费。
 * 全部基于从随身汇率复制来的核心层（src/fx/core，big.js 十进制字符串）。
 */
import currencyData from "../fx/assets/currencies.json";
import { evaluateExpression, type EvalResult } from "../fx/core/calc/index.ts";
import { convert, type RateSnapshot } from "../fx/core/fx/index.ts";
import { formatMoney, isValidDecimal, mul, add, roundTo } from "../fx/core/money/index.ts";
import { applyChain, describeAdjustment, type Adjustment } from "../fx/core/pricing/index.ts";
import { percentToRate } from "../fx/core/markup/index.ts";

export type CurrencyInfo = {
  code: string;
  name: string;
  symbol: string;
  flag: string;
  decimals: number;
  keywords: string;
};

export const CURRENCIES: CurrencyInfo[] = currencyData.currencies;
export const DEFAULT_TARGETS: string[] = currencyData.defaultSelected;
const BY_CODE = new Map(CURRENCIES.map((c) => [c.code, c]));

export function currencyInfo(code: string): CurrencyInfo {
  return BY_CODE.get(code) || { code, name: code, symbol: "", flag: "", decimals: 2, keywords: "" };
}

/** Quick chips, same as 随身汇率's DiscountBar. */
export const ADJUSTMENT_CHIPS: { label: string; adj: Adjustment }[] = [
  { label: "95折", adj: { kind: "discount", factor: "0.95" } },
  { label: "9折", adj: { kind: "discount", factor: "0.9" } },
  { label: "85折", adj: { kind: "discount", factor: "0.85" } },
  { label: "8折", adj: { kind: "discount", factor: "0.8" } },
  { label: "7折", adj: { kind: "discount", factor: "0.7" } },
  { label: "5折", adj: { kind: "discount", factor: "0.5" } },
  { label: "+10%税", adj: { kind: "addTax", rate: "0.10" } },
  { label: "退10%税", adj: { kind: "taxRefund", rate: "0.10", region: "JP" } },
];

/** Accept the keypad's × ÷ − (U+2212) and full-width characters. */
export function normalizeExpression(raw: string): string {
  return raw
    .replace(/[×xX＊]/g, "*")
    .replace(/[÷／]/g, "/")
    .replace(/[＋]/g, "+")
    .replace(/[－—−]/g, "-")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/[，,]/g, "")
    .replace(/[。]/g, ".")
    .replace(/[％]/g, "%");
}

/** 末尾一串悬空的符号只留一个（核心层会去掉）；中间连着上千个符号的不是算式。核心层是从随身汇率同步来的，长文字在这里挡住。 */
function evaluate(expr: string): EvalResult {
  const t = expr.trim().replace(/(?<![+\-*/.])([+\-*/.])[+\-*/.]+$/, "$1");
  return /[+\-*/.]{1000}/.test(t) ? { ok: false, error: "invalid characters" } : evaluateExpression(t);
}

/** 金额或算式 → 十进制字符串（「5,205」「1980×3」都行）；算不出或是负数返回 null。 */
export function evaluateAmount(raw: string): string | null {
  const ev = evaluate(normalizeExpression(raw));
  if (!ev.ok || !ev.value || !isValidDecimal(ev.value) || Number(ev.value) < 0) return null;
  return ev.value;
}

/** 数字小键盘按物理键认：NumLock 关着时 key 是 End / ArrowDown 之类，照样当数字。 */
const NUMPAD: Record<string, string> = {
  NumpadDecimal: ".",
  NumpadComma: ".",
  NumpadAdd: "+",
  NumpadSubtract: "−",
  NumpadMultiply: "×",
  NumpadDivide: "÷",
  NumpadEnter: "=",
  NumpadEqual: "=",
};

/** 中文输入法开着时 key 是 "Process"：按物理键（和 Shift）认。 */
const IME_KEYS: Record<string, [string, string]> = {
  Digit5: ["5", "%"],
  Digit8: ["8", "×"],
  Digit9: ["9", "("],
  Digit0: ["0", ")"],
  Minus: ["−", "−"],
  Equal: ["=", "+"],
  Period: [".", "."],
  Slash: ["÷", "÷"],
};

/**
 * 电脑键盘 → 计算器键。焦点不在任何输入框时也能直接敲（数字区小键盘一样）。
 * `code` 是物理键（KeyboardEvent.code），用来认小键盘和输入法下的按键。
 * 逗号不算小数点：价格里的逗号是千分位（1,980），直接忽略。
 * 返回 null 表示这个键不归计算器管。
 */
export function keyToCalcKey(key: string, code = "", shift = false): string | null {
  const pad = /^Numpad([0-9])$/.exec(code);
  if (pad) return pad[1];
  if (NUMPAD[code]) return NUMPAD[code];
  if (key === "Process" || key === "Unidentified") {
    const digit = /^Digit([0-9])$/.exec(code);
    const pair = IME_KEYS[code];
    if (pair) return pair[shift ? 1 : 0];
    return digit && !shift ? digit[1] : null;
  }
  if (/^[0-9]$/.test(key) || key === "." || key === "(" || key === ")" || key === "%" || key === "+") return key;
  if (key === "-" || key === "−") return "−";
  if (key === "*" || key === "x" || key === "X" || key === "×") return "×";
  if (key === "/" || key === "÷") return "÷";
  if (key === "Enter" || key === "=") return "=";
  if (key === "Backspace") return "⌫";
  if (key === "Escape" || key === "Delete") return "C";
  return null;
}

/**
 * 货币标记 → 币种（v2.12.0）。按顺序认，长的在前：「JP¥」先于「¥」、「HK$」先于「$」。
 * 单独的「¥ / ￥」人民币和日元都用，认不出是哪个，只去掉不切换（code 为 null）。
 */
const CURRENCY_TOKENS: { re: RegExp; code: string | null }[] = [
  { re: /JP\s?[¥￥]|J[¥￥]|円|日元|日币/i, code: "JPY" },
  { re: /CN\s?[¥￥]|RMB|人民币|元/i, code: "CNY" },
  { re: /US\s?\$|美元/i, code: "USD" },
  { re: /HK\s?\$|港币|港元/i, code: "HKD" },
  { re: /NT\s?\$|台币/i, code: "TWD" },
  { re: /MOP\s?\$/i, code: "MOP" },
  { re: /NZ\s?\$/i, code: "NZD" },
  { re: /AU?\s?\$|澳元/i, code: "AUD" },
  { re: /CA?\s?\$|加元/i, code: "CAD" },
  { re: /S\s?\$|新加坡元/i, code: "SGD" },
  { re: /R\$/, code: "BRL" },
  { re: /MX\s?\$|Mex\$/i, code: "MXN" },
  { re: /€|欧元/, code: "EUR" },
  { re: /£|英镑/, code: "GBP" },
  { re: /₩|韩元/, code: "KRW" },
  { re: /฿|泰铢/, code: "THB" },
  { re: /₫/, code: "VND" },
  { re: /₱/, code: "PHP" },
  { re: /₽/, code: "RUB" },
  { re: /₺/, code: "TRY" },
  { re: /₹/, code: "INR" },
  { re: /\$/, code: "USD" },
  { re: /[¥￥]/, code: null },
];
const CODE_WORD = new RegExp(`(?<![A-Za-z])(${CURRENCIES.map((c) => c.code).join("|")})(?![A-Za-z])`, "i");

/** 货币符号和代码：粘贴时去掉，也用来认「哪个数字是价格」。 */
const CURRENCY_MARK = new RegExp(
  [
    ...CURRENCY_TOKENS.map((t) => t.re.source),
    `(?<![A-Za-z])(?:${CURRENCIES.map((c) => c.code).join("|")}|RMB)(?![A-Za-z])`,
  ].join("|"),
  "gi",
);

/**
 * 金额里写的币种：「JP¥5,205」→ JPY、「US$12」→ USD、「5,205円」→ JPY、「EUR 9.90」→ EUR。
 * 先认三位代码，再认符号。只有「¥ 1,980」这种认不出是人民币还是日元：返回 null。
 */
export function detectCurrency(text: string): string | null {
  const t = text.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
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
/** 写在数字后面的只有文字和代码（「3,480円」「59.97 USD」）；¥ $ € 这些是写在前面的。 */
const MARK_START = new RegExp(
  `^(?:円|元|日元|日币|人民币|美元|港币|港元|台币|澳元|加元|新加坡元|欧元|英镑|韩元|泰铢|(?:${CURRENCIES.map((c) => c.code).join("|")}|RMB)(?![A-Za-z]))`,
  "i",
);
const DATE = /\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/;
/** 欧式 1.234,56 · 带千分位 1,234,567.89 · 普通 1980 / 19.99 */
const NUMBER = /\d{1,3}(?:\.\d{3})+,\d{1,2}(?!\d)|\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+(?:\.\d+)?/g;

function plainNumber(raw: string): string {
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(raw)) return raw.replace(/\./g, "").replace(",", ".");
  return raw.replace(/,/g, "");
}

/**
 * 粘贴进来的价格 → 计算器能用的算式。
 * - 本身就是金额或算式（「¥1,980」「１９８０×３」「¥1,980 x 2」）：去掉货币符号和千分位，原样留下。
 * - 夹着文字（「数量 2 ¥1,980」「税込 ¥12,980（税抜 ¥11,800）」「2026-12-08 ¥1,980」）：
 *   只取一个价格：先找带货币符号的，没有就取第一个数字；日期不算。
 *   不再把几个数字拼成一串（以前会得到 21980 这种错数）。
 * 认不出数字时返回空串。
 */
export function cleanPastedAmount(text: string): string {
  const t = text
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[，]/g, ",")
    .replace(/[．]/g, ".")
    .trim();

  const bare = t.replace(CURRENCY_MARK, "").replace(/\s+/g, "");
  if (!DATE.test(t) && /\d/.test(bare) && /^[0-9.,+\-*/×÷−()%（）＋－％xX]+$/.test(bare)) {
    const expr = bare.replace(NUMBER, plainNumber).replace(/(?<=[\d)])[xX](?=[\d(])/g, "×");
    if (!/[xX,]/.test(expr)) return expr;
  }
  const masked = t.replace(new RegExp(DATE.source, "g"), (d) => " ".repeat(d.length));
  const found = [...masked.matchAll(NUMBER)];
  if (!found.length) return "";
  const marked = found.find((m) => {
    const i = m.index ?? 0;
    const before = masked.slice(Math.max(0, i - 6), i).trimEnd();
    const after = masked.slice(i + m[0].length, i + m[0].length + 5).trimStart();
    return MARK_END.test(before) || MARK_START.test(after);
  });
  return plainNumber((marked ?? found[0])[0]);
}

export type FxRow = { code: string; value: string; text: string };

export type FxResult =
  | { ok: false; reason: "empty" | "invalid" | "negative" | "no_rate" }
  | {
      ok: true;
      /** The typed amount after the calculation. */
      entered: string;
      /** After discounts / tax. */
      final: string;
      steps: string[];
      rows: FxRow[];
      /** CNY incl. the card fee, when a fee is set and CNY is a target or the source is foreign. */
      cnyWithFee: string | null;
    };

/** "1.5" (percent) → "0.015"; invalid or out of range (0–20 %) → null. */
export function feeRate(percent: string): string | null {
  const t = percent.trim();
  if (!t) return "0";
  return t.length > 100 ? null : percentToRate(t);
}

export function computeFx(input: {
  expr: string;
  from: string;
  targets: string[];
  adjustments: Adjustment[];
  snapshot: RateSnapshot;
  feePercent?: string;
}): FxResult {
  const raw = normalizeExpression(input.expr).trim();
  if (!raw) return { ok: false, reason: "empty" };
  const ev = evaluate(raw);
  if (!ev.ok || !ev.value || !isValidDecimal(ev.value)) return { ok: false, reason: "invalid" };
  if (Number(ev.value) < 0) return { ok: false, reason: "negative" };
  if (!input.snapshot.rates[input.from]) return { ok: false, reason: "no_rate" };
  const chain = applyChain(ev.value, input.adjustments);
  const rows: FxRow[] = [];
  for (const code of input.targets) {
    if (code === input.from || !input.snapshot.rates[code]) continue;
    const value = convert(input.snapshot, input.from, code, chain.final);
    const info = currencyInfo(code);
    rows.push({ code, value, text: formatAmount(info, value) });
  }
  let cnyWithFee: string | null = null;
  const fee = feeRate(input.feePercent || "");
  if (fee && fee !== "0" && input.from !== "CNY" && input.snapshot.rates.CNY) {
    const cny = convert(input.snapshot, input.from, "CNY", chain.final);
    cnyWithFee = roundTo(mul(cny, add("1", fee)), 2);
  }
  return {
    ok: true,
    entered: ev.value,
    final: chain.final,
    steps: chain.steps.map((s) => describeAdjustment(s.adjustment)),
    rows,
    cnyWithFee,
  };
}

/**
 * Number in a currency's precision. Cents always show for 2-decimal
 * currencies ("12.50"); a 1-decimal one (TWD) drops a trailing ".0".
 */
function formatAmount(info: CurrencyInfo, value: string): string {
  return formatMoney(roundTo(value, info.decimals), info.decimals, {
    minimumFractionDigits: info.decimals === 2 ? 2 : 0,
  });
}

/** Display of an amount in its own currency: "¥1,234" / "$12.50" / "NT$990". */
export function formatIn(code: string, value: string): string {
  const info = currencyInfo(code);
  return `${info.symbol}${formatAmount(info, value)}`;
}
