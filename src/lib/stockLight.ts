/** 库存的件 → 状态灯（判断在 shared/domain/packageLight.ts）。 */
import type { StockUnitView } from "../../shared/contracts/stock.ts";
import { combineLights, NO_PACKAGE_LIGHT, packageLight, type PackageLight } from "../../shared/domain/packageLight.ts";

type Unit = Pick<StockUnitView, "packages" | "packageId" | "place" | "latestSummary">;

/** 单里没有包裹、订单已经签收的：货在手上，不能说还在等 */
const IN_HAND = packageLight({ stage: "delivered", trackingNo: null, latest: null, lastEventAt: null }, 0);

/** 单里的包裹都签收了，这件却没选在哪个里面（装它的那个删掉了、取消了）：不能跟着写已签收 */
const UNPLACED: PackageLight = { ...NO_PACKAGE_LIGHT, text: "没选包裹", title: "单里的包裹都签收了，这件还没选在哪个里面，不知道到没到" };

/** 还没分到包裹的，按可能在的那几个里最急的亮。 */
export function stockLight(u: Unit, nowMs: number): PackageLight {
  if (!u.packages.length) return u.place === "inhand" ? IN_HAND : NO_PACKAGE_LIGHT;
  const light = combineLights(u.packages.map((p) => packageLight(p, nowMs)));
  return !u.packageId && u.place !== "inhand" && light.phase === "delivered" ? UNPLACED : light;
}

/** 灯下面那一行：最新的轨迹；没有轨迹写明为什么没有。 */
export function stockLatest(u: Unit): string {
  // 只有一个包裹的，说清楚空心灯是没填单号还是没查到（手机上看不到鼠标提示）
  const one = u.packages.length === 1 ? u.packages[0]! : null;
  const none = one && !String(one.trackingNo || "").trim() ? "还没填单号" : "还没有轨迹";
  if (u.packageId) return u.latestSummary || none;
  if (one?.stage === "cancelled") return "包裹已取消";
  return u.packages.length ? `单里有 ${u.packages.length} 个包裹，还没选在哪个` : "还没有包裹";
}
