/** 库存的件 → 状态灯（判断在 shared/domain/packageLight.ts）。 */
import type { StockUnitView } from "../../shared/contracts/stock.ts";
import { combineLights, NO_PACKAGE_LIGHT, packageLight, type PackageLight } from "../../shared/domain/packageLight.ts";

type Unit = Pick<StockUnitView, "packages" | "packageId" | "place" | "latestSummary">;

/** 单里没有包裹、订单已经签收的：货在手上，不能说还在等 */
const IN_HAND = packageLight({ stage: "delivered", trackingNo: null, latest: null, lastEventAt: null }, 0);

/** 还没分到包裹的，按可能在的那几个里最急的亮。 */
export function stockLight(u: Unit, nowMs: number): PackageLight {
  if (!u.packages.length) return u.place === "inhand" ? IN_HAND : NO_PACKAGE_LIGHT;
  return combineLights(u.packages.map((p) => packageLight(p, nowMs)));
}

/** 灯下面那一行：最新的轨迹；没有轨迹写明为什么没有。 */
export function stockLatest(u: Unit): string {
  if (u.packageId) return u.latestSummary || "还没有轨迹";
  return u.packages.length ? `单里有 ${u.packages.length} 个包裹，还没分到哪个` : "还没有包裹";
}
