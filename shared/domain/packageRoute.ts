/**
 * 包裹怎么来的：直邮 / 转运（v3 R1.3）。
 *
 * 手动选的优先；没选过就按记录判断：合过箱、认出转运商、到过仓 → 转运，都没有 → 直邮。
 * 自动结果不落库，读的时候现算：轨迹、合箱、转运商一变，结果跟着变。
 */
export type PackageRoute = "direct" | "forwarding";

export type RouteHow = "manual" | "consolidation" | "forwarder" | "warehouse" | "default";

export type PackageRouteView = { route: PackageRoute; how: RouteHow };

export const ROUTE_LABEL: Record<PackageRoute, string> = { direct: "直邮", forwarding: "转运" };

/** 页面上显示的判断来源。 */
export const ROUTE_HOW_LABEL: Record<RouteHow, string> = {
  manual: "手动选的",
  consolidation: "按合箱记录",
  forwarder: "按转运商",
  warehouse: "到过仓库",
  default: "没有转运记录",
};

export function isPackageRoute(v: unknown): v is PackageRoute {
  return v === "direct" || v === "forwarding";
}

/**
 * 商家直邮专线的承运商（亚马逊跨境直邮走 ECMS）：轨迹里的「仓库」「始发站」是承运商自己的站点，
 * 不是转运仓，不能当转运的依据。
 */
export function isDirectLineCarrier(carrier: string | null | undefined, trackingNo?: string | null): boolean {
  return /\becms\b/i.test(carrier ?? "") || /^ESECM/i.test((trackingNo ?? "").trim());
}

/** 承运商自己的站点、预报这类文字，带「仓库」也不算到过转运仓。 */
export function isCarrierFacilityText(summary: string): boolean {
  return /facility|manifest|始发站|目的站|发货预报/i.test(summary);
}

export type RouteSignals = {
  manual?: string | null;
  consolidated?: boolean;
  forwarderKnown?: boolean;
  warehoused?: boolean;
};

export function decideRoute(s: RouteSignals): PackageRouteView {
  if (isPackageRoute(s.manual)) return { route: s.manual, how: "manual" };
  if (s.consolidated) return { route: "forwarding", how: "consolidation" };
  if (s.forwarderKnown) return { route: "forwarding", how: "forwarder" };
  if (s.warehoused) return { route: "forwarding", how: "warehouse" };
  return { route: "direct", how: "default" };
}
