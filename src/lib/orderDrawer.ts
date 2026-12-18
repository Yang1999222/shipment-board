/**
 * 清单 · 订单详情抽屉（v2.11.0）的纯逻辑：商品在哪个运单、金额和日期显示。
 */
import { currencyInfo } from "./fxCalc.ts";
import { shanghaiDateKey } from "./tasksApi.ts";

export type DrawerItem = {
  id: string;
  name: string;
  quantity: number;
  unitPrice?: string | null;
  cancelled?: boolean;
};

export type DrawerPackage = { id: string; trackingNo: string | null };

export type DrawerAllocation = { orderItemId: string; packageId: string; quantity: number };

/**
 * 每个商品行在哪些运单里（带件数）。整单没有分配记录、又只有一个包裹时，
 * 所有商品都算在这个包裹里（和录入与运维「商品分配」的默认一致）。
 */
export function itemParcels(
  items: DrawerItem[],
  packages: DrawerPackage[],
  allocations: DrawerAllocation[],
): Map<string, { packageId: string; trackingNo: string | null; quantity: number }[]> {
  const pkgById = new Map(packages.map((p) => [p.id, p]));
  const out = new Map<string, { packageId: string; trackingNo: string | null; quantity: number }[]>();
  if (!allocations.length && packages.length === 1) {
    const only = packages[0]!;
    for (const it of items) {
      if (!it.cancelled) out.set(it.id, [{ packageId: only.id, trackingNo: only.trackingNo, quantity: it.quantity }]);
    }
    return out;
  }
  for (const a of allocations) {
    const pkg = pkgById.get(a.packageId);
    if (!pkg) continue;
    const list = out.get(a.orderItemId) || [];
    list.push({ packageId: pkg.id, trackingNo: pkg.trackingNo, quantity: a.quantity });
    out.set(a.orderItemId, list);
  }
  return out;
}

/** 「USD 12.00」；没有金额返回 ""。 */
export function money(amount: string | null | undefined, currency: string | null | undefined): string {
  if (amount == null || amount === "") return "";
  const n = Number(amount);
  if (!Number.isFinite(n)) return "";
  // v2.17.0：千分位；日元、韩元等没有小数（按 fxCalc 的币种表）。
  const code = currency?.toUpperCase();
  const decimals = code ? currencyInfo(code).decimals : 2;
  const text = n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return code ? `${code} ${text}` : text;
}

/** 下单日期（上海）YYYY-MM-DD；没有 / 不对 → ""。 */
export function orderDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? shanghaiDateKey(ms) : "";
}
