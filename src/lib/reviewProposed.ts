/** Normalize review.proposed (mail shape or Notion flat) for create/resolve. */

import { parseMailHintsFromNotes } from "./reviewCard.ts";
import { UPS_USPS_CARRIER, isUspsImpb } from "../domain/uspsImpb.ts";

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function str(...vals: unknown[]): string {
  for (const v of vals) {
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s && s !== "null" && s !== "undefined") return s;
  }
  return "";
}

export type NormalizedReviewProposed = {
  platform: string;
  orderNo?: string;
  accountKey?: string;
  notes?: string;
  status?: string;
  currency?: string;
  amount?: string | number;
  orderedAt?: string;
  expectedDeliveryDate?: string;
  items?: {
    name: string;
    quantity?: number;
    unitPrice?: string | number;
    sku?: string;
  }[];
  package?: {
    carrier?: string;
    trackingNo?: string;
    stage?:
      | "pending_ship"
      | "in_transit"
      | "awaiting_pickup"
      | "delivered"
      | "cancelled"
      | "unknown";
  };
  trackingNo: string;
  carrier: string;
};

export function normalizeReviewProposed(
  proposed: unknown,
): NormalizedReviewProposed {
  const p = asRecord(proposed);
  const flat = asRecord(p.flat);
  const pkg = asRecord(p.package);
  const trackingNo = str(flat["运单号"], pkg.trackingNo, p.trackingNo);
  const carrier = str(
    flat["承运商"],
    pkg.carrier,
    p.carrier,
    trackingNo.startsWith("TBA")
      ? "Buy&Ship"
      : trackingNo.startsWith("ESECMJ")
        ? "ECMS"
        : trackingNo.startsWith("1Z")
          ? "UPS"
          : isUspsImpb(trackingNo)
            ? UPS_USPS_CARRIER
            : "",
  );
  const platform = str(
    p.platform,
    flat["购物平台"],
    carrier === "Buy&Ship" ? "Buy&Ship" : "",
    trackingNo ? "邮件导入" : "",
  );
  const orderNo = str(p.orderNo, flat["订单号"]);
  const product = str(flat["商品名称"]);
  const notes = str(p.notes, flat["备注"], product);
  const mailSubject = parseMailHintsFromNotes(notes).subject;
  const itemsFromProposed = Array.isArray(p.items)
    ? (p.items as NormalizedReviewProposed["items"])
    : undefined;
  const fallbackItemName =
    product ||
    mailSubject ||
    (trackingNo
      ? `${platform || "运单"} · ${trackingNo}`
      : "") ||
    "";
  const items =
    itemsFromProposed ||
    (fallbackItemName
      ? [{ name: fallbackItemName, quantity: 1 }]
      : undefined);
  const amount = str(p.amount, flat["金额"]);
  const currency = str(p.currency, flat["币种"]);
  const status = str(p.status, flat["状态"]) || undefined;

  return {
    platform,
    orderNo: orderNo || undefined,
    accountKey: str(p.accountKey) || undefined,
    notes: notes || undefined,
    status,
    currency: currency || undefined,
    amount: amount || undefined,
    orderedAt: str(p.orderedAt, flat["下单日期"]) || undefined,
    expectedDeliveryDate:
      str(p.expectedDeliveryDate, flat["预计送达"]) || undefined,
    items,
    package: trackingNo || carrier
      ? {
          carrier: carrier || undefined,
          trackingNo: trackingNo || undefined,
          stage: (str(pkg.stage) as
            | "pending_ship"
            | "in_transit"
            | "awaiting_pickup"
            | "delivered"
            | "cancelled"
            | "unknown"
            | "") || "in_transit",
        }
      : undefined,
    trackingNo,
    carrier,
  };
}

export function reviewProposedHasTracking(proposed: unknown): boolean {
  return Boolean(normalizeReviewProposed(proposed).trackingNo);
}

/** 是一封取消信：只有「是哪一单」和「收起」，不新建，也不替人选是哪张。 */
export function reviewSaysCancelled(proposed: unknown): boolean {
  return asRecord(proposed).status === "已取消";
}
