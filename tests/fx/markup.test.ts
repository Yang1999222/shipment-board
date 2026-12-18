// 复制自 suishen-huilv@ef7c898 src/core/markup/markup.test.ts
import { describe, it, expect } from 'vitest';
import {
  parseMarkupRate,
  percentToRate,
  rateToPercent,
  migrateMarkupRate,
  checkFixedRate,
  fixedRateFactor,
  sanitizeFixedRates
} from '../../src/fx/core/markup/index.ts';

describe('加价比例规则', () => {
  it('小数形式：0–0.2 合法并规范化，其余拒绝', () => {
    expect(parseMarkupRate('0')).toBe('0');
    expect(parseMarkupRate('0.0200')).toBe('0.02');
    expect(parseMarkupRate('0.2')).toBe('0.2');
    for (const bad of ['-0.01', '0.21', '2', '', 'abc', '1e2', undefined, 0.02]) {
      expect(parseMarkupRate(bad)).toBeNull();
    }
  });

  it('百分比输入：0–20 换算为小数，其余拒绝', () => {
    expect(percentToRate('2')).toBe('0.02');
    expect(percentToRate('1.5')).toBe('0.015');
    expect(percentToRate('0')).toBe('0');
    expect(percentToRate('20')).toBe('0.2');
    for (const bad of ['-1', '20.01', '200', '', ' ', 'x', null]) {
      expect(percentToRate(bad)).toBeNull();
    }
  });

  it('小数与百分比互转无精度损失', () => {
    expect(rateToPercent('0.015')).toBe('1.5');
    expect(rateToPercent('0.02')).toBe('2');
    expect(rateToPercent('0')).toBe('0');
    for (const pct of ['0.1', '0.3', '1.7', '2.35', '19.99']) {
      expect(rateToPercent(percentToRate(pct)!)).toBe(pct);
    }
  });

  it('旧数据迁移：合法保留，按百分比误填的纠正，负数 / 乱码回退默认', () => {
    expect(migrateMarkupRate('0.02', '0.02')).toBe('0.02');
    expect(migrateMarkupRate('0.015', '0.02')).toBe('0.015');
    expect(migrateMarkupRate('2', '0.02')).toBe('0.02');
    expect(migrateMarkupRate('3.5', '0')).toBe('0.035');
    expect(migrateMarkupRate('0.5', '0')).toBe('0.005');
    expect(migrateMarkupRate('-1.5', '0.02')).toBe('0.02');
    expect(migrateMarkupRate('150', '0')).toBe('0');
    expect(migrateMarkupRate('', '0.02')).toBe('0.02');
    expect(migrateMarkupRate(undefined, '0')).toBe('0');
  });
});

describe('按币种自定义汇率', () => {
  const market = '0.048'; // 参考价：1 JPY ≈ 0.048 CNY

  it('偏离参考价 2 倍以内接受并规范化', () => {
    expect(checkFixedRate('0.0465', market)).toEqual({ ok: true, value: '0.0465' });
    expect(checkFixedRate('0.02400', market)).toEqual({ ok: true, value: '0.024' });
    expect(checkFixedRate('0.096', market)).toEqual({ ok: true, value: '0.096' });
  });

  it('填反（1 CNY = 20.8 JPY）单独识别；明显离谱的拒绝', () => {
    expect(checkFixedRate('20.8', market)).toEqual({ ok: false, reason: 'inverted' });
    expect(checkFixedRate('0.5', market)).toEqual({ ok: false, reason: 'out-of-range' });
    expect(checkFixedRate('0.01', market)).toEqual({ ok: false, reason: 'out-of-range' });
    for (const bad of ['0', '-0.05', '', 'abc', undefined]) {
      expect(checkFixedRate(bad, market)).toEqual({ ok: false, reason: 'invalid' });
    }
  });

  it('系数 = 自定义 / 参考价；未设置为 1', () => {
    expect(fixedRateFactor('0.0504', market)).toBe('1.05');
    expect(fixedRateFactor(undefined, market)).toBe('1');
  });

  it('读取时清洗：只保留三位大写代码与正数，忽略 CNY', () => {
    expect(
      sanitizeFixedRates({ JPY: '0.0465', usd: '7', KRW: '-1', CNY: '1', EUR: '7.80', HKD: 0.9 })
    ).toEqual({ JPY: '0.0465', EUR: '7.8' });
    expect(sanitizeFixedRates(null)).toEqual({});
    expect(sanitizeFixedRates(['x'])).toEqual({});
  });
});
