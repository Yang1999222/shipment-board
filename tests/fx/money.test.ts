// 复制自 suishen-huilv@ef7c898 src/core/money/money.test.ts
import { describe, it, expect } from 'vitest';
import {
  add,
  sub,
  mul,
  div,
  roundTo,
  isValidDecimal,
  isPositive,
  isZero,
  formatMoney
} from '../../src/fx/core/money/index.ts';

describe('money 精确计算', () => {
  it('消除 0.1 + 0.2 浮点误差', () => {
    expect(add('0.1', '0.2')).toBe('0.3');
  });

  it('加减乘除返回字符串精确值', () => {
    expect(sub('1', '0.2')).toBe('0.8');
    expect(mul('0.9', '0.8')).toBe('0.72');
    expect(div('100', '8')).toBe('12.5');
  });

  it('除以零抛错', () => {
    expect(() => div('10', '0')).toThrow('Division by zero');
  });

  it('roundTo 按小数位四舍五入', () => {
    expect(roundTo('2.345', 2)).toBe('2.35');
    expect(roundTo('100', 0)).toBe('100');
    expect(roundTo('110000', 0)).toBe('110000');
  });

  it('isValidDecimal 识别合法与非法输入', () => {
    expect(isValidDecimal('1000')).toBe(true);
    expect(isValidDecimal('-12.5')).toBe(true);
    expect(isValidDecimal('.5')).toBe(true);
    expect(isValidDecimal('')).toBe(false);
    expect(isValidDecimal('1a2')).toBe(false);
    expect(isValidDecimal('1.2.3')).toBe(false);
  });

  it('isPositive 判断大于 0', () => {
    expect(isPositive('0.01')).toBe(true);
    expect(isPositive('0')).toBe(false);
    expect(isPositive('-5')).toBe(false);
  });

  it('isZero 判断是否为 0（含小数零）', () => {
    expect(isZero('0')).toBe(true);
    expect(isZero('0.00')).toBe(true);
    expect(isZero('0.01')).toBe(false);
  });

  it('兼容数字类型入参', () => {
    expect(add(1, 2)).toBe('3');
    expect(mul(2.5, 4)).toBe('10');
    expect(isZero(0)).toBe(true);
  });

  it('formatMoney 千分位与小数位', () => {
    expect(formatMoney('1234567', 2)).toBe('1,234,567');
    expect(formatMoney('1000', 0)).toBe('1,000');
    expect(formatMoney('12.5', 2, { minimumFractionDigits: 2 })).toBe('12.50');
  });

  it('MONEY-01/02 日元韩元按 0 位四舍五入', () => {
    expect(roundTo('12345.6', 0)).toBe('12346');
    expect(roundTo('15000.4', 0)).toBe('15000');
  });

  it('MONEY-03 三位小数五入，不被浮点误差拉低', () => {
    expect(roundTo('1234.565', 2)).toBe('1234.57');
  });

  it('MONEY-04 金额补零到两位小数', () => {
    expect(formatMoney('1234567.8', 2, { minimumFractionDigits: 2 })).toBe('1,234,567.80');
  });

  it('MONEY-05 异常结果不出现 NaN / Infinity', () => {
    expect(formatMoney('NaN', 2)).toBe('0');
    expect(isValidDecimal('Infinity')).toBe(false);
  });
});
