/** 后来发生的费用（转运费、补税…）：页面和服务端共用的名称和校验（v3 R1.4 / R1.5）。 */

export type CostKind = "forwarding_fee" | "import_tax" | "deposit_refund" | "other";
export type CostScope = "consolidation" | "package" | "unit";

export const COST_KIND_LABEL: Record<CostKind, string> = {
  forwarding_fee: "转运费",
  import_tax: "进口税",
  deposit_refund: "押金退回",
  other: "其他费用",
};

/** 同一种「退回来的钱」：记在一件货上的是商家退款，记在包裹、箱子上的是押金退回。 */
export const costLabel = (kind: string, scope: string): string =>
  kind === "deposit_refund" && scope === "unit" ? "退款" : isCostKind(kind) ? COST_KIND_LABEL[kind] : "其他费用";

/** 押金退回是减成本，其他都是加。 */
export function costSign(kind: string): 1 | -1 {
  return kind === "deposit_refund" ? -1 : 1;
}

export function isCostKind(v: unknown): v is CostKind {
  return typeof v === "string" && Object.hasOwn(COST_KIND_LABEL, v);
}

/** 金额：去掉千分位和空格，要大于 0，最多 4 位小数。不合规返回说明。 */
export function parseCostAmount(raw: unknown): { value: string } | { error: string } {
  const s = String(raw ?? "").replace(/[,\s]/g, "");
  if (!s) return { error: "请填写金额" };
  if (!/^\d{1,12}(\.\d{1,4})?$/.test(s) || Number(s) <= 0) return { error: "金额要是大于 0 的数字，最多 4 位小数" };
  return { value: s };
}

export type CostView = {
  id: string;
  kind: CostKind;
  scopeType: CostScope;
  scopeId: string;
  amount: string;
  currency: string;
  /** 折合人民币；没有那天的汇率时为 null */
  cny: string | null;
  paidDay: string;
  note: string | null;
};
