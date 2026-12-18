// 复制自 suishen-huilv@ef7c898 src/core/property.test.ts
import { describe, it, expect } from 'vitest';
import { add, sub, mul, div, roundTo, isPositive } from '../../src/fx/core/money/index.ts';
import { applyChain, applyAdjustment } from '../../src/fx/core/pricing/index.ts';

/** 确定性伪随机：属性测试可复现，不依赖 fast-check */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261204);
const SAMPLES = 50;

function money(max = 10000): string {
  return (rand() * max + 1).toFixed(2);
}

describe('money 属性不变量', () => {
  it('加法交换律：add(a,b) === add(b,a)', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const a = money();
      const b = money();
      expect(add(a, b)).toBe(add(b, a));
    }
  });

  it('加减互逆：add(sub(a,b), b) 数值回到 a（a ≥ b）', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const a = money();
      const b = money(Number(a));
      expect(Number(add(sub(a, b), b))).toBeCloseTo(Number(a), 2);
    }
  });

  it('乘除互逆：div(mul(a,b), b) 数值回到 a（b > 0）', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const a = money();
      const b = money(100);
      expect(Number(div(mul(a, b), b))).toBeCloseTo(Number(a), 2);
    }
  });

  it('roundTo 误差有界：|舍入值 − 原值| ≤ 0.5 × 10^-d', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const x = money();
      const d = Math.floor(rand() * 3);
      const rounded = Number(roundTo(x, d));
      const bound = 0.5 * Math.pow(10, -d);
      expect(Math.abs(rounded - Number(x))).toBeLessThanOrEqual(bound + 1e-12);
    }
  });
});

describe('pricing 属性不变量', () => {
  it('折扣链结果始终非负', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const amount = money();
      const adjustments = Array.from({ length: 3 }, () => ({
        kind: 'discount' as const,
        factor: (0.5 + rand() * 0.5).toFixed(2)
      }));
      const { final } = applyChain(amount, adjustments);
      expect(Number(final)).toBeGreaterThanOrEqual(0);
    }
  });

  it('纯折扣链单调不增：每一步金额 ≤ 上一步', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const amount = money();
      const factors = Array.from({ length: 3 }, () => (0.5 + rand() * 0.5).toFixed(2));
      const { steps } = applyChain(
        amount,
        factors.map((factor) => ({ kind: 'discount' as const, factor }))
      );
      let prev = Number(amount);
      for (const step of steps) {
        expect(Number(step.amount)).toBeLessThanOrEqual(prev + 1e-12);
        prev = Number(step.amount);
      }
    }
  });

  it('steps 长度与调整项数量一致', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const n = Math.floor(rand() * 5);
      const adjustments = Array.from({ length: n }, () => ({
        kind: 'addTax' as const,
        rate: (rand() * 0.2).toFixed(3)
      }));
      const { steps } = applyChain(money(), adjustments);
      expect(steps).toHaveLength(n);
    }
  });

  it('单步折扣后金额 = 原价 × 系数，且系数 ≤ 1 时不大于原价', () => {
    for (let i = 0; i < SAMPLES; i++) {
      const amount = money();
      const factor = (0.5 + rand() * 0.5).toFixed(2);
      const next = applyAdjustment(amount, { kind: 'discount', factor });
      expect(next).toBe(mul(amount, factor));
      expect(Number(next)).toBeLessThanOrEqual(Number(amount) + 1e-12);
      expect(isPositive(next)).toBe(true);
    }
  });
});
