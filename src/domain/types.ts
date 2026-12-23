/** P0 domain types for merge / event / status rules (MVP spec §4–5). */

export type OrderStatus =
  | "待发货"
  | "运输中"
  | "待取件"
  | "待集运"
  | "部分签收"
  | "已签收"
  | "已取消"
  | "待核实";

export type PackageStage =
  | "pending_ship"
  | "in_transit"
  | "awaiting_pickup"
  | "at_warehouse"
  | "delivered"
  | "cancelled"
  | "unknown";

export type MailClassification =
  | "order"
  | "shipment"
  | "tracking"
  | "consolidation"
  | "action_required"
  | "payment"
  | "non_logistics";

export type MatchResult = "update" | "create" | "review";

export type MatchReason =
  | "exact_merge_key"
  | "amazon_order_no"
  | "same_order_no"
  | "tracking_fallback"
  | "missing_keys"
  | "ambiguous_duplicates"
  | "ambiguous_tracking"
  | "no_match";

export interface MergeKeyInput {
  platform?: string | null;
  orderNo?: string | null;
  accountKey?: string | null;
}

export interface FieldPatch {
  [key: string]: string | number | null | undefined;
}

export interface LogisticsEvent {
  occurredAt: string;
  summary: string;
  eventType?: string;
  isUserConfirmed?: boolean;
}

export interface PackageView {
  id: string;
  stage: PackageStage;
  trackingNo?: string | null;
  carrier?: string | null;
  /** T09: outbound consolidation may cover multiple inbound slots. */
  fulfillmentSlots?: number;
}

export interface MatchCandidate {
  id: string;
  mergeKey?: string | null;
  trackingKey?: string | null;
  /** 这三个只在订单本身的候选上有（按订单号认同一单用） */
  orderNo?: string | null;
  platform?: string | null;
  accountKey?: string | null;
}

export interface MatchDecision {
  result: MatchResult;
  reason: MatchReason;
  targetId?: string;
  candidateIds?: string[];
}
