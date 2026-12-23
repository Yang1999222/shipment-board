/**
 * 运单上的预计日期说的是哪一头：直邮的是送到手，走转运的（没手动定过）是送到转运仓。
 * 首页、清单、日历、详情都从这里拿显示的文字，口径和库存总表（server/services/stock/view.ts）一致。
 */
import { overdueDays, overdueText } from "../../shared/domain/arrival.ts";
import type { PackageRouteView } from "../../shared/domain/packageRoute.ts";
import type { Shipment } from "../types.ts";
import { shanghaiToday } from "./etaApi.ts";
import { isShipmentDone } from "./shipmentDone.ts";

export type RouteInfo = { routes?: Record<string, PackageRouteView>; /** 到过转运仓的包裹 → 哪天到的 */ warehoused?: Record<string, string> };

const cache = new WeakMap<Shipment, { arrived: boolean; out: Shipment }>();

/** 走转运的：标成到仓日期；已经到过仓的，那个日期没用了，去掉。没变的运单还是原来那个对象。 */
export function withArrivalKind(shipments: Shipment[], info: RouteInfo | undefined): Shipment[] {
  if (!info?.routes) return shipments;
  return shipments.map((s) => {
    const id = s.serverPackageId;
    if (!s.eta || !id || info.routes![id]?.route !== "forwarding" || s.fieldLocks?.expectedDeliveryDate?.locked) return s;
    const arrived = s.packageStage === "at_warehouse" || Boolean(info.warehoused?.[id]);
    const hit = cache.get(s);
    if (hit?.arrived === arrived) return hit.out;
    const out: Shipment = arrived ? { ...s, eta: "" } : { ...s, etaAt: "warehouse" };
    cache.set(s, { arrived, out });
    return out;
  });
}

export type ArrivalLabel = {
  day: string;
  /** 「预计送达」「预计到仓」 */
  name: string;
  /** 「预计 12/16」「到仓 12/16」「原定 12月10日，已过 3 天」 */
  text: string;
  /** 过了几天还没到；没过是 0 */
  overdue: number;
};

/** 没有日期返回 null。 */
export function arrivalLabel(s: Pick<Shipment, "eta" | "etaAt" | "status" | "filterTag" | "packageStage">, nowMs = Date.now()): ArrivalLabel | null {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(s.eta || "");
  if (!m) return null;
  const day = s.eta.slice(0, 10);
  const warehouse = s.etaAt === "warehouse";
  const overdue = isShipmentDone(s as Shipment) ? 0 : overdueDays(day, shanghaiToday(nowMs));
  return {
    day,
    name: warehouse ? "预计到仓" : "预计送达",
    text: overdue ? `${warehouse ? "到仓" : ""}${overdueText(day, overdue)}` : `${warehouse ? "到仓" : "预计"} ${m[1]}/${m[2]}`,
    overdue,
  };
}
