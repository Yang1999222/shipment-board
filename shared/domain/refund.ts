/** 商家退回来的钱（v3.13.0）：记在退的那几件上，成本跟着减。页面和服务端共用。 */
import { parseCostAmount } from "./costs.ts";
import { splitFee } from "./costing.ts";

/** 出库原因：货退给商家了 */
export const SENT_BACK = "退回商家";

/** 件数改少、那件去掉了：它的费用转到同一样的别的件上，备注后面加这句 */
export const movedNote = (seq: number) => `原来记在第 ${seq} 件上，那件随件数改少去掉了`;
const MOVED = /(?:^|；)原来记在第 \d+ 件上，那件随件数改少去掉了/g;
/** 退款自己的备注，不带后来加的那句 */
export const refundNote = (note: string | null) => note?.replace(MOVED, "") || null;

/** 一笔退款分在几件上，存成几条：这几样都一样的就是同一笔。 */
export const refundKey = (r: { createdAt: Date; paidAt: Date; currency: string; note: string | null }) =>
  `${r.createdAt.toISOString()}|${r.currency}|${r.paidAt.toISOString()}|${refundNote(r.note) ?? ""}`;

export type RefundView = {
  /** 这一笔分在每件上的记录；删除时一起删 */
  ids: string[];
  amount: string;
  currency: string;
  /** 折合人民币；没有那天的汇率时为 null */
  cny: string | null;
  day: string;
  note: string | null;
  units: { id: string; name: string; seq: number; of: number; sentBack: boolean }[];
};

/** 几件一共退多少，按每件的商品成本分；有一件没填成本就按件数平分。分到 0 的那几件不记。 */
export function splitRefund(amount: string, currency: string, costs: readonly (number | null)[]): string[] {
  const typed = amount.split(".")[1]?.length ?? 0;
  const digits = Math.max(typed, ["JPY", "KRW"].includes(currency) ? 0 : 2);
  const scale = 10 ** digits;
  return splitFee(Math.round(Number(amount) * scale), costs).shares.map((n) => (n / scale).toFixed(digits));
}

export type RefundInput = { amount: string; currency: string; day: string; unitIds: string[]; /** 还没选是 null */ back: boolean | null };

/** 页面上先拦下的几样；都好了返回空。 */
export function refundProblem(v: RefundInput): string {
  const a = parseCostAmount(v.amount);
  if ("error" in a) return v.amount.trim() ? "退款金额看不出是多少，请只写一个大于 0 的数字" : "请填写退款金额";
  if (!v.currency) return "请选择退款的币种";
  if (!v.unitIds.length) return "选一下退的是哪几件";
  if (v.back == null) return "选一下货有没有退回去";
  return "";
}
