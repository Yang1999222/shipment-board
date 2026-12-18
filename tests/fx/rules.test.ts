// 复制自 suishen-huilv@ef7c898 src/core/rules/rules.test.ts
import { describe, it, expect } from 'vitest';
import { REGION_RULES, computeRefund, getRule, DEFAULT_REGION_CODE } from '../../src/fx/core/rules/index.ts';

describe('rules 地区税费配置', () => {
  it('内置默认地区可查', () => {
    expect(getRule(DEFAULT_REGION_CODE)?.name).toBe('日本');
  });

  it('日本 110000 日元含税，退 10% 后净额 100000，退税 10000', () => {
    const breakdown = computeRefund('110000', REGION_RULES.JP);
    expect(breakdown.net).toBe('100000');
    expect(breakdown.refunded).toBe('10000');
  });

  it('不适用退税的地区原样返回，退税为 0', () => {
    const breakdown = computeRefund('500', REGION_RULES.CN);
    expect(breakdown.net).toBe('500');
    expect(breakdown.refunded).toBe('0');
  });

  it('每个地区规则字段完整', () => {
    for (const rule of Object.values(REGION_RULES)) {
      expect(rule.currency).toBeTruthy();
      expect(Number(rule.taxRate)).toBeGreaterThanOrEqual(0);
      expect(Number(rule.refundRate)).toBeGreaterThanOrEqual(0);
    }
  });
});
