// 复制自 suishen-huilv@ef7c898 src/core/calc/calc.test.ts
import { describe, it, expect } from 'vitest';
import { evaluateExpression, stripTrailingOperator, hasOperator } from '../../src/fx/core/calc/index.ts';
import { roundTo } from '../../src/fx/core/money/index.ts';

function value(expr: string): string | undefined {
  return evaluateExpression(expr).value;
}

describe('calc 算式解析', () => {
  it('四则运算与优先级', () => {
    expect(value('2+3*4')).toBe('14');
    expect(value('(2+3)*4')).toBe('20');
    expect(value('10-4/2')).toBe('8');
  });

  it('CALC-01 先乘除后加减：1 + 2 × 3 = 7', () => {
    expect(value('1+2*3')).toBe('7');
  });

  it('精确小数：0.1 + 0.2 = 0.3', () => {
    expect(value('0.1+0.2')).toBe('0.3');
  });

  it('一元负号', () => {
    expect(value('-5+3')).toBe('-2');
    expect(value('-(2+3)')).toBe('-5');
  });

  it('% 按手机计算器规则：加减为左侧百分比', () => {
    expect(value('100+10%')).toBe('110');
    expect(value('100-10%')).toBe('90');
  });

  it('% 在乘除中为纯比例', () => {
    expect(value('100*10%')).toBe('10');
    expect(value('100/10%')).toBe('1000');
  });

  it('折扣连乘：1000 打 8 折', () => {
    expect(value('1000*0.8')).toBe('800');
  });

  it('非法字符与除零返回 not ok', () => {
    expect(evaluateExpression('1+abc').ok).toBe(false);
    expect(evaluateExpression('10/0').ok).toBe(false);
    expect(evaluateExpression('').ok).toBe(false);
  });

  it('起始运算符无法解析为数字，返回 not ok', () => {
    expect(evaluateExpression('*5').ok).toBe(false);
    expect(evaluateExpression(') 1 + 2').ok).toBe(false);
  });

  it('悬空运算符可剥离后再计算', () => {
    expect(stripTrailingOperator('100+')).toBe('100');
    expect(hasOperator('100+10')).toBe(true);
    expect(hasOperator('100')).toBe(false);
  });

  it('CALC-06 10 ÷ 3 保留两位为 3.33', () => {
    expect(roundTo(value('10/3')!, 2)).toBe('3.33');
  });

  it('CALC-12 大数乘积返回整数字符串，不出现科学计数法', () => {
    const v = value('99999999*99')!;
    expect(v).toBe('9899999901');
    expect(v).not.toMatch(/e/i);
  });
});
