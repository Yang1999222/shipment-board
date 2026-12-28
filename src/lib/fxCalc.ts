/**
 * 汇率计算器的纯逻辑：算式 → 折扣 / 税 → 各币种金额，外加刷卡手续费。粘贴的价格怎么认在 priceText.ts。
 * 全部基于从随身汇率复制来的核心层（src/fx/core，big.js 十进制字符串）。
 */
import currencyData from "../fx/assets/currencies.json";
import { evaluateExpression, type EvalResult } from "../fx/core/calc/index.ts";
import { convert, type RateSnapshot } from "../fx/core/fx/index.ts";
import { formatMoney, isValidDecimal, mul, add, roundTo } from "../fx/core/money/index.ts";
import { applyChain, describeAdjustment, type Adjustment } from "../fx/core/pricing/index.ts";
import { percentToRate } from "../fx/core/markup/index.ts";
import { decimalCommas } from "./priceText.ts";

export { cleanPastedAmount, detectCurrency, readPrice, splitCurrencyInput, type PastedPrice } from "./priceText.ts";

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

/** Accept the keypad's × ÷ − (U+2212) and full-width characters. 「1,980」的逗号是千分位；「19,99」的是小数点（德国、法国的写法）。 */
export function normalizeExpression(raw: string): string {
  return decimalCommas(raw.replace(/，/g, ","))
    .replace(/[×xX＊]/g, "*")
    .replace(/[÷／]/g, "/")
    .replace(/[＋]/g, "+")
    .replace(/[－—−]/g, "-")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/,/g, "")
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

/** 刚按过「=」、或者前面已经是一个数时，粘贴进来的是新的一笔，不能接在后面拼成一个大数。selected：选中了一段要换掉。 */
export function insertPasted(expr: string, pasted: string, at: [number, number], fresh = false): string {
  const [from, to] = at;
  const before = expr.slice(0, from);
  const after = expr.slice(to);
  if (fresh || (from === to && (/[\d.)%]\s*$/.test(before) || /^\s*[\d.(]/.test(after)))) return pasted;
  return before + pasted + after;
}

/** 「+/−」：把最后那个数变成负的，再按变回来。加减后面的直接换符号，乘除后面的加括号。 */
export function toggleSign(expr: string): string {
  const e = expr.trimEnd();
  if (!e) return "−";
  if (e === "−" || e === "-") return "";
  const wrapped = /^(.*)\([−-](\d*\.?\d+%?)\)$/.exec(e);
  if (wrapped) return wrapped[1]! + wrapped[2]!;
  const m = /(?:\d[\d,]*\.?\d*|\.\d+)%?$/.exec(e);
  if (!m) return expr;
  const before = e.slice(0, m.index);
  if (!before) return `−${m[0]}`;
  const last = before.at(-1)!;
  const head = before.slice(0, -1);
  if (last === "+") return `${head}−${m[0]}`;
  // 前面这个减号是负号（在开头、括号或乘除后面），去掉就行；不然是减，换成加
  if (last === "−" || last === "-") return !head || /[(×÷*/]$/.test(head) ? head + m[0] : `${head}+${m[0]}`;
  if (/[×÷*/]/.test(last)) return `${before}(−${m[0]})`;
  return last === "(" ? `${before}−${m[0]}` : expr;
}

/** 这种货币在哪儿用：粘贴认出来以后写给人看。 */
const PLACES: Record<string, string> = {
  CNY: "中国", USD: "美国", JPY: "日本", EUR: "欧元区", HKD: "中国香港", GBP: "英国", KRW: "韩国", THB: "泰国", SGD: "新加坡", AUD: "澳大利亚",
  CAD: "加拿大", TWD: "中国台湾", MOP: "中国澳门", CHF: "瑞士", MYR: "马来西亚", NZD: "新西兰", VND: "越南", IDR: "印度尼西亚", PHP: "菲律宾", AED: "阿联酋",
  RUB: "俄罗斯", TRY: "土耳其", SEK: "瑞典", NOK: "挪威", DKK: "丹麦", INR: "印度", MXN: "墨西哥", BRL: "巴西", ZAR: "南非", SAR: "沙特",
};
export const placeOf = (code: string): string => PLACES[code] ?? "";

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
  /** 计算器按了「+/−」：负数也照样换算；记成订单的地方不开 */
  allowNegative?: boolean;
}): FxResult {
  const raw = normalizeExpression(input.expr).trim();
  if (!raw || raw === "-") return { ok: false, reason: "empty" };
  const ev = evaluate(raw);
  if (!ev.ok || !ev.value || !isValidDecimal(ev.value)) return { ok: false, reason: "invalid" };
  if (Number(ev.value) < 0 && !input.allowNegative) return { ok: false, reason: "negative" };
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
  return value.startsWith("-") ? `−${formatIn(code, value.slice(1))}` : `${info.symbol}${formatAmount(info, value)}`;
}

/** 只有数字，不带符号：计算器大字那两行，币种写在旁边。 */
export function formatPlain(code: string, value: string): string {
  return formatAmount(currencyInfo(code), value).replace(/^-/, "−");
}
