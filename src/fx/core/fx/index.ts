/**
 * 复制自随身汇率 suishen-huilv@ef7c898 src/core/fx/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名）。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
import { div, mul, roundTo } from '../money/index.ts';
export type RateSource = 'live' | 'cache' | 'builtin';

/** 汇率快照报文结构版本；上游 / 静态快照升级结构时同步递增 */
export const RATES_SCHEMA_VERSION = 1;

/** 汇率快照：统一以 USD 为基准，rates[X] = 1 美元可兑多少 X */
export interface RateSnapshot {
  base: 'USD';
  rates: Record<string, string>;
  source: RateSource;
  /** 数据报价时间（ISO 8601） */
  fetchedAt: string;
  schemaVersion?: number;
}

/** 1 单位 from 兑 to：amount / rates[from] * rates[to] */
export function convert(
  snapshot: RateSnapshot,
  from: string,
  to: string,
  amount: string
): string {
  if (from === to) return amount;
  const fromRate = snapshot.rates[from];
  const toRate = snapshot.rates[to];
  if (!fromRate || !toRate) throw new Error(`Missing rate: ${from} or ${to}`);
  // 换算结果截到 8 位小数，消除除法循环残留；展示舍入由币种小数位在界面层处理
  return roundTo(mul(div(amount, fromRate), toRate), 8);
}

/** 1 单位 code 折合多少 CNY */
export function cnyPerUnit(snapshot: RateSnapshot, code: string): string {
  if (code === 'CNY') return '1';
  const rate = snapshot.rates[code];
  if (!rate) throw new Error(`Missing rate: ${code}`);
  return roundTo(div(snapshot.rates.CNY, rate), 8);
}

/**
 * 旧版 / 兜底数据多为「1 CNY 兑多少 X」的 CNY 基准，
 * 这里归一化成 USD 基准快照，供核心层统一消费。
 */
export function fromCnyBase(
  cnyRates: Record<string, string | number>,
  source: RateSource,
  fetchedAt: string
): RateSnapshot {
  const cnyUsd = cnyRates.USD;
  if (cnyUsd === undefined || Number(cnyUsd) <= 0) {
    throw new Error('CNY-base rates must contain USD');
  }
  const rates: Record<string, string> = { CNY: '1' };
  for (const [code, val] of Object.entries(cnyRates)) {
    rates[code] = roundTo(div(String(val), String(cnyUsd)), 8);
  }
  rates.USD = '1';
  return { base: 'USD', rates, source, fetchedAt };
}
