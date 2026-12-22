import type { CostView } from "./costs.ts";

/** 箱里的一个包裹。 */
export type BoxPackage = {
  id: string;
  orderId: string | null;
  name: string;
  /** 寄到转运仓那一段的单号 */
  inboundNo: string | null;
  stage: string;
};

/** v3 一箱：packed = 已合箱、单号还没填；shipped = 已填单号发出。 */
export type BoxView = {
  id: string;
  status: "packed" | "shipped";
  forwarder: string | null;
  warehouse: string | null;
  carrier: string | null;
  trackingNo: string | null;
  note: string | null;
  createdAt: string;
  shippedAt: string | null;
  packages: BoxPackage[];
  costs: CostView[];
};
