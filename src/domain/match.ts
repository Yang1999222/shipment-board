import type { MatchCandidate, MatchDecision } from "./types.ts";
import { buildMergeKey, buildTrackingKey } from "./mergeKey.ts";
import { findSameOrders, isAmazonPlatform } from "../../shared/domain/sameOrder.ts";

export interface MatchInput {
  platform?: string | null;
  orderNo?: string | null;
  accountKey?: string | null;
  carrier?: string | null;
  trackingNo?: string | null;
  existing: MatchCandidate[];
}

/**
 * Conservative matcher:
 * - exact merge key → update
 * - 没有同键订单，但有同一个订单号的（写法不同、带前缀或看不见的字符，或早先认错了亚马逊站）
 *   → 更新那一单，不新建（shared/domain/sameOrder.ts）
 * - missing keys → review (no invented merge)
 * - multiple hits → review
 * - tracking-only fallback only when a single clear hit exists
 * - otherwise create or review (prefer review when ambiguous)
 */
export function decideMatch(input: MatchInput): MatchDecision {
  const mergeKey = buildMergeKey({
    platform: input.platform,
    orderNo: input.orderNo,
    accountKey: input.accountKey,
  });

  if (!mergeKey || !input.existing.some((c) => c.mergeKey === mergeKey)) {
    const same = findSameOrders(input, input.existing);
    if (same.length === 1) {
      return { result: "update", reason: isAmazonPlatform(same[0]!.platform) ? "amazon_order_no" : "same_order_no", targetId: same[0]!.id };
    }
    if (same.length > 1) {
      return { result: "review", reason: "ambiguous_duplicates", candidateIds: same.map((c) => c.id) };
    }
  }

  if (!mergeKey) {
    const trackingKey = buildTrackingKey(input.carrier, input.trackingNo);
    if (!trackingKey) {
      return { result: "review", reason: "missing_keys" };
    }

    const hits = input.existing.filter((c) => c.trackingKey === trackingKey);
    if (hits.length === 1) {
      return {
        result: "update",
        reason: "tracking_fallback",
        targetId: hits[0]!.id,
      };
    }
    if (hits.length > 1) {
      return {
        result: "review",
        reason: "ambiguous_tracking",
        candidateIds: hits.map((h) => h.id),
      };
    }
    // Tracking present but no order identity → still conservative: review before create
    return { result: "review", reason: "missing_keys" };
  }

  const hits = input.existing.filter((c) => c.mergeKey === mergeKey);
  if (hits.length === 1) {
    return {
      result: "update",
      reason: "exact_merge_key",
      targetId: hits[0]!.id,
    };
  }
  if (hits.length > 1) {
    return {
      result: "review",
      reason: "ambiguous_duplicates",
      candidateIds: hits.map((h) => h.id),
    };
  }
  return { result: "create", reason: "no_match" };
}
