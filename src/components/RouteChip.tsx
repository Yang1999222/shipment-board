import { ROUTE_HOW_LABEL, ROUTE_LABEL, type PackageRouteView } from "../../shared/domain/packageRoute.ts";

/** 直邮 / 转运小标记（v3 R1.3）；悬停看判断来源。 */
export function RouteChip({ view }: { view: PackageRouteView }) {
  return (
    <span className="route-chip" data-route={view.route} title={`${ROUTE_LABEL[view.route]} · ${ROUTE_HOW_LABEL[view.how]}`}>
      {ROUTE_LABEL[view.route]}
    </span>
  );
}
