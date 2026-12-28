/** 删运单之前先看一眼（GET 不方便带几百个，用 POST /api/shipments/delete/preview）：删除框照这个写，服务端照实际会删的算。 */
import { COST_KIND_LABEL, costSign, isCostKind } from "./costs.ts";

export type DeleteFee = { kind: string; currency: string; /** 两位小数的字；押金退回是负的 */ amount: string };
export type DeletePreview = {
  /** 会整单删掉的有几单（选中的就是它最后的包裹）：只有这种才问「账单要不要一起删」 */
  orders: number;
  /** 这几单里一共有几件货，会一起从库存里去掉（取消了的不算） */
  pieces: number;
  /** 订单还在、只删其中包裹的：这些包裹上记着的钱，同一种同一币种加在一起；删了就不在账单和成本里 */
  fees: DeleteFee[];
};

const feeText = (f: DeleteFee) => `${isCostKind(f.kind) ? COST_KIND_LABEL[f.kind] : "费用"} ${Number(f.amount).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${f.currency}`;

/** 同一种、同一币种的加起来；押金退回算负的，正好抵掉的不写。 */
export function sumFees(rows: readonly { kind: string; currency: string; amount: string | number }[]): DeleteFee[] {
  const sums = new Map<string, { kind: string; currency: string; n: number }>();
  for (const r of rows) {
    const key = `${r.kind}|${r.currency}`;
    const hit = sums.get(key) ?? { kind: r.kind, currency: r.currency, n: 0 };
    hit.n += Number(r.amount) * costSign(r.kind);
    sums.set(key, hit);
  }
  return [...sums.values()].flatMap(({ n, ...f }) => (Math.abs(n) < 0.005 ? [] : [{ ...f, amount: n.toFixed(2) }]));
}

/** 删除框里要多说的话；没记过费用是空的。`n`：一共选了几个运单。 */
export function deleteNote(p: DeletePreview, n: number): string {
  if (!p.fees.length) return "";
  return `${n === 1 ? "这个包裹" : "其中有的包裹"}记着${p.fees.map(feeText).join("、")}。订单还在，删掉后这笔钱不在账单和成本里，恢复运单时一起回来。`;
}
