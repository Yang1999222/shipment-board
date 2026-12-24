/**
 * Classify legacy Notion / local rows against the formal server ledger
 * before switching the main board to server-only reads.
 */

import { platformKey } from "../../shared/domain/names.ts";
import { sameOrderKey } from "../../shared/domain/sameOrder.ts";

export type LedgerMigrateBucket = "create" | "matched" | "conflict";

export type LedgerCandidate = {
  id: string;
  platform?: string | null;
  orderNo?: string | null;
  mergeKey?: string | null;
  trackingNo?: string | null;
};

export type LedgerMigrateRow = {
  id: string;
  bucket: LedgerMigrateBucket;
  reason: string;
  matchedOrderId?: string;
};

function norm(s?: string | null): string {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

export function classifyLedgerCandidate(
  candidate: LedgerCandidate,
  server: LedgerCandidate[],
): LedgerMigrateRow {
  const byMerge = candidate.mergeKey
    ? server.filter((s) => s.mergeKey && s.mergeKey === candidate.mergeKey)
    : [];
  if (byMerge.length === 1) {
    return {
      id: candidate.id,
      bucket: "matched",
      reason: "merge_key",
      matchedOrderId: byMerge[0]!.id,
    };
  }
  if (byMerge.length > 1) {
    return {
      id: candidate.id,
      bucket: "conflict",
      reason: "ambiguous_merge_key",
    };
  }

  const track = norm(candidate.trackingNo);
  if (track) {
    const byTrack = server.filter((s) => norm(s.trackingNo) === track);
    if (byTrack.length === 1) {
      return {
        id: candidate.id,
        bucket: "matched",
        reason: "tracking_no",
        matchedOrderId: byTrack[0]!.id,
      };
    }
    if (byTrack.length > 1) {
      return {
        id: candidate.id,
        bucket: "conflict",
        reason: "ambiguous_tracking",
      };
    }
  }

  const platform = platformKey(candidate.platform);
  const orderNo = norm(candidate.orderNo);
  if (platform && orderNo) {
    const key = sameOrderKey(candidate);
    const byPair = server.filter(
      (s) => (platformKey(s.platform) === platform && norm(s.orderNo) === orderNo) || (key && sameOrderKey(s) === key),
    );
    if (byPair.length === 1) {
      return {
        id: candidate.id,
        bucket: "matched",
        reason: "platform_order",
        matchedOrderId: byPair[0]!.id,
      };
    }
    if (byPair.length > 1) {
      return {
        id: candidate.id,
        bucket: "conflict",
        reason: "ambiguous_platform_order",
      };
    }
  }

  return { id: candidate.id, bucket: "create", reason: "no_match" };
}

export function summarizeLedgerMigrate(rows: LedgerMigrateRow[]) {
  return {
    create: rows.filter((r) => r.bucket === "create").length,
    matched: rows.filter((r) => r.bucket === "matched").length,
    conflict: rows.filter((r) => r.bucket === "conflict").length,
  };
}
