import type { MergeKeyInput } from "./types.ts";

/** Fullwidth pipe, same as Notion「订单同步规则」. */
export const MERGE_SEP = "｜";

export function normalizePart(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/**
 * Build merge key: platform｜orderNo[｜accountKey].
 * Returns null when platform or orderNo is missing (do not invent empty keys).
 */
export function buildMergeKey(input: MergeKeyInput): string | null {
  const platform = normalizePart(input.platform);
  const orderNo = normalizePart(input.orderNo);
  if (!platform || !orderNo) return null;

  const accountKey = normalizePart(input.accountKey);
  return accountKey
    ? `${platform}${MERGE_SEP}${orderNo}${MERGE_SEP}${accountKey}`
    : `${platform}${MERGE_SEP}${orderNo}`;
}

export function buildTrackingKey(
  carrier: string | null | undefined,
  trackingNo: string | null | undefined,
): string | null {
  const c = normalizePart(carrier).toLowerCase();
  const t = normalizePart(trackingNo).replace(/\s+/g, "").toUpperCase();
  if (!c || !t) return null;
  return `${c}${MERGE_SEP}${t}`;
}

export function buildDedupeKey(
  source: string | null | undefined,
  externalId: string | null | undefined,
): string | null {
  const s = normalizePart(source);
  const id = normalizePart(externalId);
  if (!s || !id) return null;
  return `${s}${MERGE_SEP}${id}`;
}
