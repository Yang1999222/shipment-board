/**
 * 复制自随身汇率 suishen-huilv@ef7c898 src/core/pricing/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名）。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
import { add, div, mul } from '../money/index.ts';

/** 折扣：factor='0.8' 即 8 折；加税：rate='0.10' 即加 10%；退税：rate='0.10' 即剔除 10% 含税 */
export type Adjustment =
  | { kind: 'discount'; factor: string }
  | { kind: 'addTax'; rate: string }
  | { kind: 'taxRefund'; rate: string; region: string };

/** 单笔调整后的金额（字符串十进制） */
export function applyAdjustment(amount: string, adj: Adjustment): string {
  switch (adj.kind) {
    case 'discount':
      return mul(amount, adj.factor);
    case 'addTax':
      return mul(amount, add('1', adj.rate));
    case 'taxRefund':
      // 含税价 → 退税后净额： gross / (1 + rate)
      return div(amount, add('1', adj.rate));
  }
}

export interface ChainResult {
  final: string;
  /** 每一步调整后的金额，便于界面展示与撤销 */
  steps: Array<{ adjustment: Adjustment; amount: string }>;
}

/** 按顺序叠加一串调整，返回最终金额与逐步明细 */
export function applyChain(amount: string, adjustments: Adjustment[]): ChainResult {
  let current = amount;
  const steps: ChainResult['steps'] = [];
  for (const adjustment of adjustments) {
    current = applyAdjustment(current, adjustment);
    steps.push({ adjustment, amount: current });
  }
  return { final: current, steps };
}

/** 折扣系数转中文折口：0.95 → 9.5折，0.9 → 9折，0.5 → 5折 */
export function discountLabel(factor: string): string {
  const zhe = Number(factor) * 10;
  const text = Number.isInteger(zhe) ? String(zhe) : zhe.toFixed(1);
  return `${text}折`;
}

/** 调整项的界面文案 */
export function describeAdjustment(adj: Adjustment): string {
  switch (adj.kind) {
    case 'discount':
      return `已按${discountLabel(adj.factor)}计算`;
    case 'addTax':
      return `加 ${Number(adj.rate) * 100}% 税`;
    case 'taxRefund':
      return `退 ${Number(adj.rate) * 100}% 税`;
  }
}
