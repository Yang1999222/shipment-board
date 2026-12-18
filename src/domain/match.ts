import type { MatchCandidate, MatchDecision } from "./types.ts";
import { buildMergeKey, buildTrackingKey } from "./mergeKey.ts";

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
