/**
 * 复制自随身汇率 suishen-huilv@ef7c898 src/core/calc/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名），以及把构造参数属性改成普通字段（本仓库开了 erasableSyntaxOnly）。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
import Big from 'big.js';

/**
 * 自研安全算式解析器：只支持 + - * / % 与括号，不使用 eval / new Function。
 *
 * `%` 按手机计算器规则：
 *  - 100 + 10% = 110（在加减中表示左侧金额的百分之十）
 *  - 100 - 10% = 90
 *  - 100 × 10% = 10（在乘除中表示纯比例 0.1）
 *  - 100 ÷ 10% = 1000
 */

type Node =
  | { t: 'num'; value: string }
  | { t: 'unary'; sign: 1 | -1; node: Node }
  | { t: 'binary'; op: '+' | '-' | '*' | '/'; left: Node; right: Node }
  | { t: 'percent'; node: Node };

export interface EvalResult {
  ok: boolean;
  /** 计算结果（字符串十进制），ok 为 true 时存在 */
  value?: string;
  error?: string;
}

type Token =
  | { kind: 'num'; value: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'percent' };

function tokenize(input: string): Token[] | null {
  const cleaned = input.replace(/\s+/g, '');
  if (cleaned === '') return null;
  if (!/^[0-9+\-*/().%]+$/.test(cleaned)) return null;

  const matches = cleaned.match(/(\d+\.?\d*|\.\d+|[+\-*/()%])/g);
  if (!matches) return null;
  if (matches.join('') !== cleaned) return null;

  return matches.map((m): Token => {
    if (/^\d|\./.test(m)) return { kind: 'num', value: m };
    if (m === '(') return { kind: 'lparen' };
    if (m === ')') return { kind: 'rparen' };
    if (m === '%') return { kind: 'percent' };
    return { kind: 'op', op: m as '+' | '-' | '*' | '/' };
  });
}

class Parser {
  private pos = 0;
  private tokens: Token[];
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): Node {
    const node = this.parseExpression();
    if (this.pos < this.tokens.length) throw new Error('unexpected token');
    return node;
  }

  private parseExpression(): Node {
    let left = this.parseTerm();
    for (;;) {
      const t = this.peek();
      if (t?.kind !== 'op' || (t.op !== '+' && t.op !== '-')) break;
      this.next();
      const right = this.parseTerm();
      left = { t: 'binary', op: t.op, left, right };
    }
    return left;
  }

  private parseTerm(): Node {
    let left = this.parsePercent();
    for (;;) {
      const t = this.peek();
      if (t?.kind !== 'op' || (t.op !== '*' && t.op !== '/')) break;
      this.next();
      const right = this.parsePercent();
      left = { t: 'binary', op: t.op, left, right };
    }
    return left;
  }

  private parsePercent(): Node {
    const node = this.parseUnary();
    if (this.peek()?.kind === 'percent') {
      this.next();
      return { t: 'percent', node };
    }
    return node;
  }

  private parseUnary(): Node {
    const t = this.peek();
    if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
      this.next();
      const sign: 1 | -1 = t.op === '+' ? 1 : -1;
      return { t: 'unary', sign, node: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Node {
    const t = this.peek();
    if (t?.kind === 'lparen') {
      this.next();
      const node = this.parseExpression();
      if (this.peek()?.kind !== 'rparen') throw new Error('missing )');
      this.next();
      return node;
    }
    if (t?.kind === 'num') {
      this.next();
      return { t: 'num', value: t.value };
    }
    throw new Error('unexpected token');
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }
}

function evalNode(node: Node): Big {
  switch (node.t) {
    case 'num':
      return new Big(node.value);
    case 'unary':
      return node.sign === 1 ? evalNode(node.node) : evalNode(node.node).neg();
    case 'percent':
      return evalNode(node.node).div(100);
    case 'binary': {
      const left = evalNode(node.left);
      if (node.op === '+' || node.op === '-') {
        // 加减语境：右侧百分数 = 左侧金额的百分之几
        if (node.right.t === 'percent') {
          const fraction = evalNode(node.right.node).div(100);
          const delta = left.times(fraction);
          return node.op === '+' ? left.plus(delta) : left.minus(delta);
        }
        const right = evalNode(node.right);
        return node.op === '+' ? left.plus(right) : left.minus(right);
      }
      const right = evalNode(node.right);
      if (right.eq(0)) throw new Error('Division by zero');
      return node.op === '*' ? left.times(right) : left.div(right);
    }
  }
}

/** 去掉末尾悬空的运算符 / 小数点，便于输入过程中实时预览 */
export function stripTrailingOperator(expr: string): string {
  return expr.replace(/[+\-*/.]+$/, '');
}

/** 判断表达式是否含运算符（用于决定展示算式还是结果） */
export function hasOperator(expr: string): boolean {
  return /[+\-*/%]/.test(expr);
}

/** 解析并计算算式；任何非法输入都返回 { ok:false }，不抛到界面层 */
export function evaluateExpression(rawExpr: string): EvalResult {
  const cleaned = stripTrailingOperator(rawExpr.trim());
  if (cleaned === '') return { ok: false, error: 'empty' };

  try {
    const tokens = tokenize(cleaned);
    if (!tokens) return { ok: false, error: 'invalid characters' };
    const ast = new Parser(tokens).parse();
    const value = evalNode(ast);
    const numeric = Number(value.toString());
    if (Number.isNaN(numeric) || !Number.isFinite(numeric)) {
      return { ok: false, error: 'not finite' };
    }
    return { ok: true, value: value.toString() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'parse error' };
  }
}
