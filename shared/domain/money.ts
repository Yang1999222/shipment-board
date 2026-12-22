/** 从邮件 / 粘贴文本里读合计金额，认欧洲写法（1.299,00 €）和英美写法（$1,299.00）。 */

export type ParsedMoney = { amount: number; currency: string };

const SYMBOL_CURRENCY: Record<string, string> = {
  "€": "EUR", EUR: "EUR", "£": "GBP", GBP: "GBP", $: "USD", US$: "USD", USD: "USD",
  "¥": "JPY", "￥": "JPY", "JP¥": "JPY", 円: "JPY", JPY: "JPY", CNY: "CNY", RMB: "CNY", 元: "CNY", HKD: "HKD", HK$: "HKD",
};

/**
 * 「1,299.00」「1.299,00」「49,99」「8,909」→ 数。
 * 两种分隔符都有时最后一个是小数点；只有一个时，后面正好三位算千分位。
 */
export function parseMoneyNumber(raw: string): number | null {
  const s = raw.replace(/[\s\u00a0']/g, "");
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  let plain = s;
  if (comma >= 0 && dot >= 0) {
    plain = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (comma >= 0 || dot >= 0) {
    const sep = comma >= 0 ? "," : ".";
    const groups = s.split(sep);
    const thousands = groups.slice(1).every((g) => g.length === 3) && groups[0]!.length <= 3 && groups[0] !== "0";
    plain = thousands ? groups.join("") : groups.length === 2 ? groups.join(".") : "";
  }
  const n = Number(plain);
  return plain && Number.isFinite(n) ? n : null;
}

const CUR = "(?:JP¥|US\\$|HK\\$|JPY|EUR|GBP|USD|CNY|RMB|HKD|[€£$¥￥])";
const NUM = "(\\d[\\d.,]*\\d|\\d)";
const STRONG = "(?:Order Total|Grand Total|Total for this order|Gesamtbetrag|Gesamtsumme|注文合計|ご請求額|订单总计|订单总额|订单总价)";
const WEAK = "(?:(?<![A-Za-z-])Total|Summe|合計|合计|総額|总额|总计|总价)";

/** 找「合计」后面的金额。必须带币种标记；「Subtotal」「Total before tax」不算。 */
export function findTotalAmount(text: string): ParsedMoney | null {
  for (const label of [STRONG, WEAK]) {
    const re = new RegExp(`${label}[\\s:：]{0,40}(?:(${CUR})\\s*${NUM}|${NUM}\\s*(${CUR}|円|元))`, "gi");
    for (const m of text.matchAll(re)) {
      const mark = (m[1] ?? m[4])!.toUpperCase();
      const amount = parseMoneyNumber((m[2] ?? m[3])!);
      const currency = SYMBOL_CURRENCY[mark];
      if (amount !== null && currency) return { amount, currency };
    }
  }
  return null;
}

const LINE = new RegExp(`^(?:(${CUR})\\s*${NUM}|${NUM}\\s*(${CUR}|円|元))$`, "i");

/** 整行就是一个带币种的金额。 */
export function readMoneyLine(line: string): ParsedMoney | null {
  const m = LINE.exec(line.trim());
  if (!m) return null;
  const amount = parseMoneyNumber((m[2] ?? m[3])!);
  const currency = SYMBOL_CURRENCY[(m[1] ?? m[4])!.toUpperCase()];
  return amount !== null && currency ? { amount, currency } : null;
}
