/** 运单卡 → 状态灯（判断在 shared/domain/packageLight.ts）。 */
import {
  NO_PACKAGE_LIGHT,
  packageLight,
  packagePhase,
  STALE_AFTER_MS,
  staleHours,
  type LightPackage,
  type PackageLight,
  type PackagePhase,
} from "../../shared/domain/packageLight.ts";
import type { Shipment } from "../types.ts";
import { isShipmentDone } from "./shipmentDone.ts";

/** 没有包裹阶段的卡片（老快照）按卡片状态认。 */
const STAGE_OF_STATUS: Record<string, string> = {
  待发货: "pending_ship",
  待核实: "pending_ship",
  运输中: "in_transit",
  待集运: "at_warehouse",
  待取件: "awaiting_pickup",
};

export function lightPackageOf(s: Shipment): LightPackage {
  const known = s.packageStage && s.packageStage !== "unknown" ? s.packageStage : null;
  const stage = isShipmentDone(s)
    ? known === "cancelled" || s.status === "已取消"
      ? "cancelled"
      : "delivered"
    : s.status === "待集运"
      ? "at_warehouse"
      : known || STAGE_OF_STATUS[s.status] || "unknown";
  return { stage, trackingNo: s.trackingNo, latest: s.packageLatest ?? s.latest, lastEventAt: s.eventAt, trackingSince: s.trackingSince };
}

/** 卡片只会整张换掉，不会原地改，所以同一张卡片的阶段不变（几千张、每分钟重画，不重复跑正则）。 */
const phaseCache = new WeakMap<Shipment, PackagePhase>();

export function shipmentPhase(s: Shipment): PackagePhase {
  let phase = phaseCache.get(s);
  if (!phase) phaseCache.set(s, (phase = packagePhase(lightPackageOf(s))));
  return phase;
}

export function shipmentLight(s: Shipment, nowMs: number): PackageLight {
  if (s.source === "server" && !s.serverPackageId && !isShipmentDone(s)) return NO_PACKAGE_LIGHT;
  return packageLight(lightPackageOf(s), nowMs);
}

/** 停更了多少小时；没停更 null。 */
export const shipmentStaleHours = (s: Shipment, nowMs = Date.now(), afterMs = STALE_AFTER_MS): number | null =>
  staleHours(lightPackageOf(s), nowMs, afterMs);

export const isStaleShipment = (s: Shipment, nowMs = Date.now(), afterMs = STALE_AFTER_MS): boolean => shipmentStaleHours(s, nowMs, afterMs) != null;
