/**
 * v3 进销存的钱怎么算（需求 §3.1）。前后端共用，只有这一份。
 *
 * 金额在这里一律是「分」（整数，人民币），不会有 0.1 + 0.2 的误差；
 * null = 不知道（没填成本、没有汇率），和 0 不是一回事，任何合计都不能把它当 0。
 */

/** "12.34" → 1234；空的、不是数字的返回 null。四舍五入到分。 */
export function toCents(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(String(v).trim());
  if (!m || (!m[2] && !m[3])) return null;
  const frac = `${m[3] ?? ""}000`;
  const cents = Number(m[2] || "0") * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(cents)) return null;
  return m[1] && cents ? -cents : cents;
}

/** 1234 → "12.34" */
export function centsText(c: number | null): string | null {
  if (c == null) return null;
  const a = Math.abs(c);
  return `${c < 0 ? "-" : ""}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/**
 * 把 total 按 weights 的比例分成几份，算到分，最大余数法：各份加起来一定正好等于 total。
 * 权重全是 0（或没有）时平分。total 可以是负数（押金退回）。
 */
export function splitCents(total: number, weights: readonly number[]): number[] {
  const n = weights.length;
  if (!n) return [];
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  // 退款比那一件的成本还多时，成本是负的：按 0 分
  const pos = weights.map((x) => Math.max(0, x));
  const sum = pos.reduce((a, b) => a + b, 0);
  const w = sum > 0 ? pos : pos.map(() => 1);
  const all = sum > 0 ? sum : n;
  const exact = w.map((x) => (abs * x) / all);
  const out = exact.map(Math.floor);
  let left = abs - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % n, left--) out[order[k]!.i]!++;
  return out.map((x) => (x ? x * sign : 0));
}

/** 一笔费用分到几件：有一件没有商品价就整笔按件数平分（复审 A4）。 */
export function splitFee(total: number, itemCosts: readonly (number | null)[]): { shares: number[]; byCount: boolean } {
  const byCount = itemCosts.some((c) => c == null) || itemCosts.every((c) => !c);
  return { shares: splitCents(total, byCount ? itemCosts.map(() => 1) : (itemCosts as number[])), byCount };
}

export type OrderLine = { id: string; quantity: number; /** 标价，原币 */ unitPrice: number | null };

/**
 * 一单里每件的商品成本（分）。订单有实付：按标价比例摊实付，运费、优惠、积分都在里面；
 * 有一行没标价就按件数平分。订单没有实付：用标价折人民币，没标价的是 null（没填成本）。
 */
export function orderUnitCosts(lines: readonly OrderLine[], paidCents: number | null, lineCents: (l: OrderLine) => number | null): Map<string, (number | null)[]> {
  const out = new Map<string, (number | null)[]>();
  if (paidCents == null) {
    for (const l of lines) out.set(l.id, Array.from({ length: l.quantity }, () => lineCents(l)));
    return out;
  }
  const units = lines.flatMap((l) => Array.from({ length: l.quantity }, () => l));
  const priced = units.every((l) => l.unitPrice != null && l.unitPrice > 0);
  const shares = splitCents(paidCents, units.map((l) => (priced ? l.unitPrice! : 1)));
  units.forEach((l, i) => out.set(l.id, [...(out.get(l.id) ?? []), shares[i]!]));
  return out;
}

export type SaleStatus = "expected" | "realized" | "returned" | "cancelled";
export const SALE_STATUS_LABEL: Record<SaleStatus, string> = { expected: "已发货", realized: "交易成功", returned: "已退货", cancelled: "已取消" };

/**
 * 一笔卖出的利润（分）：到手 − 成本 − 手续费 − 发货运费。
 * 退货：货回来了，只亏掉退不回的手续费和运费。取消：不计盈亏。有件没填成本：不知道，返回 null。
 */
export function saleProfit(s: { status: SaleStatus; price: number; platformFee: number; shippingFee: number; costs: readonly (number | null)[] }): number | null {
  if (s.status === "cancelled") return 0;
  if (s.status === "returned") return -(s.platformFee + s.shippingFee) || 0;
  let cost = 0;
  for (const c of s.costs) {
    if (c == null) return null;
    cost += c;
  }
  return s.price - cost - s.platformFee - s.shippingFee;
}

/** 渠道默认费率（百分比，如 0.6）→ 手续费（分）。 */
export function feeFromRate(price: number, ratePercent: string | number | null | undefined): number {
  const r = Number(ratePercent ?? 0);
  return Number.isFinite(r) && r > 0 ? Math.round((price * r) / 100) : 0;
}
