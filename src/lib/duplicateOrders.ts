import { isPlaceholderPlatform, platformKey, platformName } from "../../shared/domain/names.ts";
import { orderNoKey } from "../../shared/domain/orderNo.ts";
import { sameOrderKey } from "../../shared/domain/sameOrder.ts";
import { buildMergeKey } from "../domain/mergeKey.ts";
import { normalizeTrackingNo } from "./tracking.ts";
import type { Shipment } from "../types.ts";
import type { PasteCandidate } from "./pasteParse.ts";

export type DuplicateHit = {
  shipmentId: string;
  name: string;
  platform: string;
  orderId: string;
  trackingNo: string;
  reason: "merge_key" | "tracking_no" | "order_no";
  detail: string;
};

export function findDuplicateShipments(
  candidate: PasteCandidate,
  shipments: Shipment[],
): DuplicateHit[] {
  const hits: DuplicateHit[] = [];
  const mergeKey =
    buildMergeKey({ platform: platformName(candidate.platform), orderNo: candidate.orderNo }) || candidate.mergeKey;
  const same = sameOrderKey(candidate);
  const no = orderNoKey(candidate.orderNo);
  const tracking = candidate.trackingNo
    ? normalizeTrackingNo(candidate.trackingNo)
    : "";

  for (const s of shipments) {
    const sKey = buildMergeKey({
      platform: platformName(s.platform),
      orderNo: s.orderId,
    });
    const sTrack = normalizeTrackingNo(s.trackingNo || "");

    if ((mergeKey && mergeKey === sKey) || (same && same === sameOrderKey({ platform: s.platform, orderNo: s.orderId }))) {
      hits.push({
        shipmentId: s.pageId || s.id,
        name: s.name,
        platform: s.platform,
        orderId: s.orderId,
        trackingNo: s.trackingNo,
        reason: "merge_key",
        detail: `订单号相同：${candidate.orderNo}`,
      });
      continue;
    }
    if (tracking && sTrack && tracking === sTrack) {
      hits.push({
        shipmentId: s.pageId || s.id,
        name: s.name,
        platform: s.platform,
        orderId: s.orderId,
        trackingNo: s.trackingNo,
        reason: "tracking_no",
        detail: `运单号相同：${tracking}`,
      });
      continue;
    }
    if (
      no &&
      no === orderNoKey(s.orderId) &&
      (!candidate.platform ||
        !s.platform ||
        platformKey(candidate.platform) === platformKey(s.platform) ||
        isPlaceholderPlatform(s.platform))
    ) {
      hits.push({
        shipmentId: s.pageId || s.id,
        name: s.name,
        platform: s.platform,
        orderId: s.orderId,
        trackingNo: s.trackingNo,
        reason: "order_no",
        detail: `订单号相同：${candidate.orderNo}`,
      });
    }
  }

  // Dedupe by shipment id
  const seen = new Set<string>();
  return hits.filter((h) => {
    if (seen.has(h.shipmentId)) return false;
    seen.add(h.shipmentId);
    return true;
  });
}
