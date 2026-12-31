import { boardFetch } from "./boardFetch.ts";
import { call } from "./stockApi.ts";
export type ApiReviewSourceMail = {
  subject?: string | null;
  source?: string | null;
  receivedAt?: string | Date | null;
  externalId?: string | null;
};

export type ApiReviewItem = {
  id: string;
  reason: string;
  candidates: unknown;
  proposed: unknown;
  sourceRecordId: string | null;
  status: string;
  resolution: unknown;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  /** Joined from source_records when sourceRecordId is set. */
  sourceMail?: ApiReviewSourceMail | null;
  /** 看板里已经有的单：自己的单号对上的，或信里提到的包裹（v3.6.0）；只有拆开记的「号-2」时是那几张（v3.7.1） */
  known?: { orderId: string; packageId: string; name: string }[];
  /** 是它自己的单号对上了，不只是信里提到 */
  sameTracking?: boolean;
  /** 没单号也没说要办什么：建不了单、对不上单 */
  deadEnd?: boolean;
  /** 可能是看板里的哪几张，取消了的也在内 */
  choices?: ReviewChoice[];
  /** 转运商、快递来信要你办的事；warning = 发件人不是它自己的 */
  needs?: { text: string; warning: string | null } | null;
};

export type ReviewChoice = { orderId: string; name: string; status: string; day: string; /** 没有下单日期，这一天是录入的日子 */ dayRecorded?: true; /** 「保温杯 ×1」 */ goods: string[] };

/** 最近 30 天系统自己收好的信。 */
export type ReviewAuto = {
  days: number;
  linked: { total: number; items: { subject: string; at: string; orderId: string; packageId: string }[] };
  /** 要你办的信，来信之后轨迹写着办好了的；why = 照哪一条轨迹收的 */
  settled: { total: number; items: { subject: string; at: string; orderId: string; packageId: string; why: string }[] };
  skipped: { total: number; items: { subject: string; at: string; source: string }[] };
};

export async function fetchReviewAuto(): Promise<ReviewAuto> {
  const res = await boardFetch("/api/review-items/auto", { cache: "no-store" });
  if (!res.ok) throw new Error(`没拿到自动收好的信：HTTP ${res.status}`);
  return (await res.json()) as ReviewAuto;
}

export type ResolveAction =
  | "ignore"
  | "link_existing"
  | "confirm_create"
  | "split";

export const REVIEW_REASON_LABEL: Record<string, string> = {
  duplicate_merge_key: "和已有的单重复",
  ambiguous_merge_key: "对上好几单",
  same_order_unclear: "这个订单号有几张单，认不出是哪张",
  split_parts_only: "看板里只有拆开记的单，没有整单那张",
  ambiguous_tracking: "单号对上好几单",
  missing_keys: "没有订单号",
  untrusted_sender: "发件人不在白名单",
  tracking_key_missing: "缺运单键 / 待补轨迹",
  extract_fail: "没认出单号",
  needs_action: "要你办的",
  return_no_order: "退货、退款的信，没对上单子",
  unknown_site: "亚马逊站点待定",
  manual: "手动加的",
  domestic_tracking_candidate: "国内段单号候选",
};

/** 为什么在队列里。要你办的事排在别的原因前面：旧信记的还是「没认出单号」 */
export const reviewReason = (item: Pick<ApiReviewItem, "reason" | "needs">): string => (item.needs ? "needs_action" : item.reason);
export const reviewReasonText = (item: Pick<ApiReviewItem, "reason" | "needs">): string => REVIEW_REASON_LABEL[reviewReason(item)] || item.reason;

/** 「办好了」：把这几封要办的信收起来 */
export const needsDone = (ids: string[]) => call<{ done: number; ids: string[] }>("/api/review-items/needs-done", "POST", { ids });
/** 「撤销」：刚收起来的那几封放回来 */
export const needsUndo = (ids: string[]) => call<{ done: number }>("/api/review-items/needs-undo", "POST", { ids });

export async function fetchOpenReviewItems(): Promise<ApiReviewItem[]> {
  const res = await boardFetch("/api/review-items", { cache: "no-store" });
  if (!res.ok) throw new Error(`拉取核实队列失败：HTTP ${res.status}`);
  const data = (await res.json()) as {
    ok?: boolean;
    reviewItems?: ApiReviewItem[];
  };
  return data.reviewItems || [];
}

export async function createReviewItem(input: {
  reason: string;
  candidates?: unknown;
  proposed?: unknown;
}): Promise<{ ok: boolean; reviewItem?: ApiReviewItem; message?: string }> {
  const res = await boardFetch("/api/review-items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (await res.json()) as {
    ok: boolean;
    reviewItem?: ApiReviewItem;
    message?: string;
  };
}

export async function resolveReviewItem(
  id: string,
  input: {
    action: ResolveAction;
    targetOrderId?: string;
    note?: string;
    platform?: string;
  },
): Promise<{ ok: boolean; message?: string; sideEffect?: unknown; track?: ReviewTrackResult; /** 单号已经在看板里，没新建，并进去了 */ merged?: boolean; /** 做了什么、哪张单 */ said?: string; /** 没办成，要打开哪一单去改 */ open?: { orderId: string; packageId?: string } }> {
  const res = await boardFetch(`/api/review-items/${encodeURIComponent(id)}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    sideEffect?: unknown;
    track?: ReviewTrackResult;
    merged?: boolean;
    said?: string;
    open?: { orderId: string; packageId?: string };
  };
}

/** The query the server runs right after a tracking number is linked. */
export type ReviewTrackResult = {
  ok: boolean;
  pending: boolean;
  inserted?: number;
  eventCount?: number;
  cached?: boolean;
  provider?: string;
  message?: string;
};

/** One line for the review queue: what the immediate query found. */
export function describeReviewTrack(track?: ReviewTrackResult): string {
  if (!track) return "";
  if (track.pending) return "物流商响应较慢，正在后台查询，稍后到「物流动态检测」查看。";
  if (!track.ok) return `已写入物流动态检测，但这次没查到轨迹：${track.message || "查询失败"}`;
  if (track.cached) return "已写入物流动态检测（刚查过，用的是已有轨迹）。";
  const n = track.inserted ?? 0;
  return n > 0
    ? `已写入物流动态检测，查到 ${n} 条新轨迹。`
    : "已写入物流动态检测，物流商暂时还没有轨迹。";
}

export async function cleanupNonLogisticsReviews(): Promise<{
  ok: boolean;
  ignored?: number;
  scanned?: number;
  message?: string;
}> {
  const res = await boardFetch("/api/review-items/cleanup-non-logistics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await res.json()) as {
    ok: boolean;
    ignored?: number;
    scanned?: number;
    message?: string;
  };
}

export async function confirmTrackingReviews(): Promise<{
  ok: boolean;
  created?: number;
  failed?: number;
  scanned?: number;
  message?: string;
}> {
  const res = await boardFetch("/api/review-items/confirm-tracking", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await res.json()) as {
    ok: boolean;
    created?: number;
    failed?: number;
    scanned?: number;
    message?: string;
  };
}

export function summarizeProposed(proposed: unknown): string {
  if (!proposed || typeof proposed !== "object") return "（无提案）";
  const p = proposed as Record<string, unknown>;
  const flat = (p.flat || {}) as Record<string, unknown>;
  const bits = [
    flat["购物平台"] || p.platform,
    flat["订单号"] || p.orderNo,
    flat["运单号"] ||
      (p.package as { trackingNo?: string } | undefined)?.trackingNo,
    flat["商品名称"] || p.notes,
  ].filter(Boolean);
  return bits.length ? bits.map(String).join(" · ") : "（无提案字段）";
}
