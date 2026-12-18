// 复制自 suishen-huilv@ef7c898 src/core/fx/fx.test.ts
import { describe, it, expect } from 'vitest';
import { convert, cnyPerUnit, fromCnyBase, type RateSnapshot } from '../../src/fx/core/fx/index.ts';
import { roundTo, formatMoney } from '../../src/fx/core/money/index.ts';

const snapshot: RateSnapshot = {
  base: 'USD',
  rates: { USD: '1', CNY: '7.2', JPY: '150', EUR: '0.92' },
  source: 'builtin',
  fetchedAt: '2026-11-24T00:00:00Z'
};

/** 测试文档固定汇率：USD 基准 CNY=7.2, JPY=150, KRW=1400, EUR=0.9 */
const fixed: RateSnapshot = {
  base: 'USD',
  rates: { USD: '1', CNY: '7.2', JPY: '150', KRW: '1400', EUR: '0.9' },
  source: 'live',
  fetchedAt: '2026-11-24T00:00:00Z'
};

describe('fx 汇率换算', () => {
  it('日元折人民币：10000 JPY = 480 CNY', () => {
    expect(convert(snapshot, 'JPY', 'CNY', '10000')).toBe('480');
  });

  it('同币种原样返回', () => {
    expect(convert(snapshot, 'USD', 'USD', '123.45')).toBe('123.45');
  });

  it('跨币种往返一致', () => {
    const cny = convert(snapshot, 'JPY', 'CNY', '10000');
    const back = convert(snapshot, 'CNY', 'JPY', cny);
    expect(back).toBe('10000');
  });

  it('cnyPerUnit 给出单位价', () => {
    expect(cnyPerUnit(snapshot, 'CNY')).toBe('1');
    expect(cnyPerUnit(snapshot, 'JPY')).toBe('0.048');
  });

  it('缺失汇率抛错', () => {
    expect(() => convert(snapshot, 'JPY', 'KRW', '10')).toThrow('Missing rate');
  });

  it('cnyPerUnit 缺汇率抛错', () => {
    expect(() => cnyPerUnit(snapshot, 'KRW')).toThrow();
  });

  it('FX-01 1000 日元 → 人民币 48.00', () => {
    expect(roundTo(convert(fixed, 'JPY', 'CNY', '1000'), 2)).toBe('48');
    expect(formatMoney('48', 2, { minimumFractionDigits: 2 })).toBe('48.00');
  });

  it('FX-02 100 元 → 日元 2,083', () => {
    expect(roundTo(convert(fixed, 'CNY', 'JPY', '100'), 0)).toBe('2083');
  });

  it('FX-03 10,000 韩元 → 人民币 51.43', () => {
    expect(roundTo(convert(fixed, 'KRW', 'CNY', '10000'), 2)).toBe('51.43');
  });

  it('FX-04 100 欧元 → 日元 16,667', () => {
    expect(roundTo(convert(fixed, 'EUR', 'JPY', '100'), 0)).toBe('16667');
  });

  it('FX-05 同币种换算保持原值', () => {
    expect(roundTo(convert(fixed, 'CNY', 'CNY', '100'), 2)).toBe('100');
  });

  it('fromCnyBase 缺少 USD 基准价时抛错', () => {
    expect(() => fromCnyBase({ CNY: '1', JPY: '23.8' }, 'builtin', '')).toThrow();
  });

  it('fromCnyBase 把 CNY 基准归一化为 USD 基准', () => {
    const snap = fromCnyBase(
      { CNY: '1', USD: '0.14', JPY: '23.8' },
      'builtin',
      '2026-11-24T00:00:00Z'
    );
    expect(snap.rates.USD).toBe('1');
    // JPY per USD = 23.8 / 0.14 = 170
    expect(snap.rates.JPY).toBe('170');
  });
});
