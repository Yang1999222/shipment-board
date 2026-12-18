/**
 * 复制自随身汇率 suishen-huilv@ef7c898 src/core/money/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名）。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
import Big from 'big.js';

/** 十进制金额一律用字符串传递，避免 0.1 + 0.2 这类浮点误差 */
export type DecimalString = string;

// 四舍五入（ROUND_HALF_UP），与手机计算器 / 财务习惯一致
Big.RM = 1;

/** 把字符串或数字转成 Big；空串按 0 处理 */
export function toBig(input: number | string): Big {
  if (typeof input === 'number') {
    return new Big(String(input));
  }
  const cleaned = input.trim();
  if (cleaned === '') return new Big(0);
  return new Big(cleaned);
}

/** 判断字符串是否是合法有限十进制数（允许负号、小数点） */
export function isValidDecimal(input: string): boolean {
  const cleaned = input.trim();
  if (!/^-?\d*\.?\d+$/.test(cleaned)) return false;
  try {
    return Number.isFinite(Number(toBig(cleaned).toString()));
  } catch {
    return false;
  }
}

export function add(a: number | string, b: number | string): DecimalString {
  return toBig(a).plus(toBig(b)).toString();
}

export function sub(a: number | string, b: number | string): DecimalString {
  return toBig(a).minus(toBig(b)).toString();
}

export function mul(a: number | string, b: number | string): DecimalString {
  return toBig(a).times(toBig(b)).toString();
}

export function div(a: number | string, b: number | string): DecimalString {
  const divisor = toBig(b);
  if (divisor.eq(0)) throw new Error('Division by zero');
  return toBig(a).div(divisor).toString();
}

/** 按指定小数位四舍五入，返回字符串 */
export function roundTo(value: number | string, decimals: number): DecimalString {
  if (decimals < 0) throw new Error('decimals must be >= 0');
  return toBig(value).round(decimals).toString();
}

/** 是否大于 0 */
export function isPositive(value: number | string): boolean {
  return toBig(value).gt(0);
}

/** 是否为 0 */
export function isZero(value: number | string): boolean {
  return toBig(value).eq(0);
}

export interface FormatOptions {
  /** 最少小数位，默认 0 */
  minimumFractionDigits?: number;
  /** 是否使用千分位分组，默认 true */
  grouping?: boolean;
}

/**
 * 展示格式化：按币种小数位截断显示，不改变内部精确值。
 * 注意：舍入应在展示前用 roundTo 完成，这里只负责分组与小数位呈现。
 */
export function formatMoney(
  value: number | string,
  decimals: number,
  opts: FormatOptions = {}
): string {
  const { minimumFractionDigits = 0, grouping = true } = opts;
  let num: number;
  try {
    num = Number(toBig(value).toString());
  } catch {
    return '0';
  }
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits,
    maximumFractionDigits: decimals,
    useGrouping: grouping
  }).format(num);
}
