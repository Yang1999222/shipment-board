/**
 * 复制自随身汇率 suishen-huilv@ef7c898 src/core/markup/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名）。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
import { toBig, isValidDecimal } from '../money/index.ts';

/**
 * 刷卡手续费 / 自定义换汇加价的取值规则。
 * 存储里一律是小数（0.02 = 2%），界面一律按百分比输入和显示。
 */

/** 加价上限 20%：刷卡手续费通常 1%–3%，换汇点差也很少超过 10%，再高基本是输错了 */
export const MAX_MARKUP_RATE = '0.2';
export const MAX_MARKUP_PERCENT = '20';

function inRange(value: string, max: string): boolean {
  const big = toBig(value);
  return big.gte(0) && big.lte(max);
}

/** 规范化十进制字符串：去掉多余的 0（'2.50' → '2.5'，'0.0200' → '0.02'） */
function normalize(value: string): string {
  return toBig(value).toString();
}

/** 校验小数形式的加价比例；合法返回规范化字符串，不合法返回 null */
export function parseMarkupRate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !isValidDecimal(raw)) return null;
  return inRange(raw, MAX_MARKUP_RATE) ? normalize(raw) : null;
}

/** 界面输入的百分比（'2' = 2%）转为存储用小数；不合法返回 null */
export function percentToRate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !isValidDecimal(raw)) return null;
  if (!inRange(raw, MAX_MARKUP_PERCENT)) return null;
  return normalize(toBig(raw).div(100).toString());
}

/** 存储用小数转为界面显示的百分比（'0.015' → '1.5'） */
export function rateToPercent(rate: string): string {
  return normalize(toBig(rate).times(100).toString());
}

/**
 * 读取旧版本保存的加价比例：
 * - 0–20% 的合法小数原样保留；
 * - 大于 0.2、不超过 20 的值视为当初按百分比误填（旧界面输 2 实际变成 +200%），换算为 /100；
 * - 负数、乱码、超过 20 一律回退默认值。
 */
export function migrateMarkupRate(raw: unknown, fallback: string): string {
  const ok = parseMarkupRate(raw);
  if (ok !== null) return ok;
  if (typeof raw === 'string' && isValidDecimal(raw) && inRange(raw, MAX_MARKUP_PERCENT)) {
    return percentToRate(raw) ?? fallback;
  }
  return fallback;
}

/**
 * 按币种自定义汇率（rateMode = 'fixed'）：用户直接填「1 单位外币 = 多少 CNY」，
 * 例如换汇点牌价「1 JPY = 0.0465 CNY」。没填的币种继续用参考价。
 * 为了不影响卡片之间的换算，这里换算成相对参考价的系数，与刷卡 / 加价模式走同一条路径。
 */

/** 自定义汇率允许偏离参考价的倍数：0.5×–2×，超出基本是输错或填反 */
export const FIXED_RATE_TOLERANCE = '2';

export type FixedRateCheck =
  | { ok: true; value: string }
  | { ok: false; reason: 'invalid' | 'out-of-range' | 'inverted' };

function withinTolerance(value: string, market: string): boolean {
  const ratio = toBig(value).div(toBig(market));
  return ratio.gte(toBig(1).div(FIXED_RATE_TOLERANCE)) && ratio.lte(FIXED_RATE_TOLERANCE);
}

/**
 * 校验用户填的单位汇率（CNY / 1 单位外币）。market 为参考价下的同口径值。
 * 填反（例如把「1 CNY = 21.5 JPY」的 21.5 填进来）单独识别，便于提示用户。
 */
export function checkFixedRate(raw: unknown, market: string): FixedRateCheck {
  if (typeof raw !== 'string' || !isValidDecimal(raw) || !toBig(raw).gt(0)) {
    return { ok: false, reason: 'invalid' };
  }
  if (withinTolerance(raw, market)) return { ok: true, value: normalize(raw) };
  const inverse = toBig(1).div(toBig(raw)).toString();
  if (withinTolerance(inverse, market)) return { ok: false, reason: 'inverted' };
  return { ok: false, reason: 'out-of-range' };
}

/** 自定义汇率相对参考价的系数；未设置时为 1 */
export function fixedRateFactor(custom: string | undefined, market: string): string {
  if (!custom) return '1';
  return toBig(custom).div(toBig(market)).toString();
}

/** 读取保存的自定义汇率表：只保留「三位大写代码 → 正的十进制数」 */
export function sanitizeFixedRates(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Z]{3}$/.test(code) || code === 'CNY') continue;
    if (typeof value === 'string' && isValidDecimal(value) && toBig(value).gt(0)) {
      out[code] = normalize(value);
    }
  }
  return out;
}
