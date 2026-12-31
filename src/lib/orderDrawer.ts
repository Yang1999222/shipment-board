/**
 * 清单 · 订单详情抽屉（v2.11.0）的纯逻辑：商品在哪个运单、金额和日期显示。
 */
import { looseShares, type ParcelsView } from "../../shared/domain/parcels.ts";
import { nameKey } from "../../shared/domain/stock.ts";
import { currencyInfo } from "./fxCalc.ts";
import { shanghaiDateKey } from "./tasksApi.ts";

export type DrawerItem = {
  id: string;
  name: string;
  quantity: number;
  unitPrice?: string | null;
  cancelled?: boolean;
};

/** 一样商品在哪几个运单里、各几件；left：还没选在哪个包裹的件数 */
export type ItemPlace = { where: { packageId: string; trackingNo: string | null; quantity: number }[]; left: number };

/**
 * 每样商品在哪。读的是运单详情「包裹和商品」那一份（服务端按算成本的规矩摆好的），两边说的一样：
 * 取消了的包裹不算，里面的货等于还没选；只剩一个没取消的、又没分过，就都在它里面。
 * 商品、整单取消了的，照原来分的写，不问在哪个包裹。
 */
export function itemParcels(view: Pick<ParcelsView, "items" | "parcels" | "cancelled">): Map<string, ItemPlace> {
  const loose = new Map(looseShares(view.items, view.parcels).map((s) => [s.itemId, s.quantity]));
  return new Map(view.items.map((it) => {
    const off = it.cancelled || view.cancelled;
    const where = view.parcels.filter((p) => off || p.stage !== "cancelled").flatMap((p) => {
      const quantity = p.items.find((s) => s.itemId === it.id)?.quantity ?? 0;
      return quantity ? [{ packageId: p.id, trackingNo: p.trackingNo, quantity }] : [];
    });
    return [it.id, { where, left: off || !view.parcels.length ? 0 : (loose.get(it.id) ?? 0) }];
  }));
}

/** 抽屉里的一行对上那份里的哪一样：同名的两行那边并成了一样，按名字找 */
export function placeOf(view: Pick<ParcelsView, "items">, places: ReadonlyMap<string, ItemPlace>, item: DrawerItem): ItemPlace | undefined {
  const key = nameKey(item.name);
  return places.get(item.id) ?? places.get(view.items.find((i) => nameKey(i.name) === key)?.id ?? "");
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
