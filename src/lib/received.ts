/** 「已签收」的几条规则：哪些包裹能点、说的是哪个包裹、什么时候先问一句。按键在 components/ReceivedButton.tsx。 */
import type { Shipment } from "../types.ts";
import type { ForwardingData } from "./forwardingApi.ts";
import { isShipmentDone } from "./shipmentDone.ts";
import { shipmentPhase } from "./shipmentLight.ts";

/** 还没签收的包裹才有；还没有包裹的单没有。 */
export const canReceive = (s: Shipment): boolean => s.source === "server" && Boolean(s.serverPackageId) && !isShipmentDone(s);

/** 标的是包裹，不是整单：一单有几个包裹的，写明是第几个。 */
export const parcelName = (s: Shipment): string => `${s.name || s.item || "未命名"}${(s.packageTotal ?? 1) > 1 ? `（第 ${s.packageNo} 个包裹）` : ""}`;

type Routes = Pick<ForwardingData, "routes" | "warehoused" | "packages">;

/** 走转运的，看板还没看到它从转运仓发出来：在仓里，或者还在去仓库的路上。 */
export function notSentHome(s: Shipment, info: Routes | undefined): boolean {
  const phase = shipmentPhase(s);
  if (phase === "at_warehouse") return true;
  // 清关、国内派送、待取件：已经在回来的路上了
  if (phase !== "awaiting_inbound" && phase !== "intl_transit") return false;
  const id = s.serverPackageId ?? "";
  const route = info?.routes?.[id];
  // 合箱发走的、到过仓又走了的、换过单号的，都是从仓里出来了
  return route?.route === "forwarding" && route.how !== "consolidation" && !info?.warehoused?.[id] && !info?.packages[id]?.domesticTrackingNo && !s.trackingSince;
}

/**
 * 「已签收」是东西到你手里，转运仓收到的不算。标错了，在途、在手的数和占用的钱都跟着错，而且看着像是对的，想不起来撤销：
 * 所以还没从转运仓发出来的先问一句。不用问的返回 null。
 */
export function askFirst(list: readonly Shipment[], info: Routes | undefined): string | null {
  const inside = list.filter((s) => notSentHome(s, info));
  if (!inside.length) return null;
  const which = list.length === 1 ? `「${parcelName(list[0]!)}」走转运，看板还没看到它` : `这 ${list.length} 个里有 ${inside.length} 个走转运，看板还没看到它们`;
  return `${which}从转运仓发出来。\n「已签收」是东西到你手里了，转运仓收到的不算。\n\n${list.length === 1 ? "已经" : "都已经"}到你手里了吗？`;
}
