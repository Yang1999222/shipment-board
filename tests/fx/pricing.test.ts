// 复制自 suishen-huilv@ef7c898 src/core/pricing/pricing.test.ts
import { describe, it, expect } from 'vitest';
import {
  applyAdjustment,
  applyChain,
  describeAdjustment,
  discountLabel
} from '../../src/fx/core/pricing/index.ts';
import { roundTo } from '../../src/fx/core/money/index.ts';

describe('pricing 折扣 / 税费 / 退税', () => {
  it('折扣：1000 打 8 折 = 800', () => {
    expect(applyAdjustment('1000', { kind: 'discount', factor: '0.8' })).toBe('800');
  });

  it('加税：1000 加 10% 税 = 1100', () => {
    expect(applyAdjustment('1000', { kind: 'addTax', rate: '0.10' })).toBe('1100');
  });

  it('退税：110000 日元退 10% 税 = 100000', () => {
    expect(
      applyAdjustment('110000', { kind: 'taxRefund', rate: '0.10', region: 'JP' })
    ).toBe('100000');
  });

  it('链式叠加：1000 → 8 折 → 加 10% 税 = 880', () => {
    const result = applyChain('1000', [
      { kind: 'discount', factor: '0.8' },
      { kind: 'addTax', rate: '0.10' }
    ]);
    expect(result.final).toBe('880');
    expect(result.steps).toHaveLength(2);
  });

  it('去掉最后一步即可撤销链式调整', () => {
    const adjustments = [
      { kind: 'discount', factor: '0.8' } as const,
      { kind: 'addTax', rate: '0.10' } as const
    ];
    const { final } = applyChain('1000', adjustments);
    expect(final).toBe('880');
    const beforeLast = applyChain('1000', adjustments.slice(0, -1));
    expect(beforeLast.final).toBe('800');
  });

  it('PRICE-01 10,000 日元打 8 折 = 8,000', () => {
    expect(applyAdjustment('10000', { kind: 'discount', factor: '0.8' })).toBe('8000');
  });

  it('PRICE-02 接着再打 9 折，折扣连乘 = 7,200', () => {
    const result = applyChain('10000', [
      { kind: 'discount', factor: '0.8' },
      { kind: 'discount', factor: '0.9' }
    ]);
    expect(result.final).toBe('7200');
  });

  it('PRICE-06 10,800 退 8% 税 = 10,000', () => {
    expect(applyAdjustment('10800', { kind: 'taxRefund', rate: '0.08', region: 'TH' })).toBe('10000');
  });

  it('PRICE-07 1,000 退 10% 税 ≈ 909', () => {
    expect(roundTo(applyAdjustment('1000', { kind: 'taxRefund', rate: '0.10', region: 'JP' }), 0)).toBe('909');
  });

  it('PRICE-08 先 8 折再加 10% 税 = 8,800', () => {
    const result = applyChain('10000', [
      { kind: 'discount', factor: '0.8' },
      { kind: 'addTax', rate: '0.10' }
    ]);
    expect(result.final).toBe('8800');
  });

  it('文案与折扣标签', () => {
    expect(discountLabel('0.95')).toBe('9.5折');
    expect(discountLabel('0.85')).toBe('8.5折');
    expect(discountLabel('0.5')).toBe('5折');
    expect(describeAdjustment({ kind: 'discount', factor: '0.8' })).toBe('已按8折计算');
    expect(describeAdjustment({ kind: 'addTax', rate: '0.10' })).toBe('加 10% 税');
    expect(describeAdjustment({ kind: 'taxRefund', rate: '0.10', region: 'JP' })).toBe(
      '退 10% 税'
    );
  });
});
