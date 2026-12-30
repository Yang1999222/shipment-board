/**
 * 汇率换算页「关联订单」的搜索（v2.3.0）。
 *
 * 每单的可搜文字（单号、平台、商品、备注、运单号）只在订单列表变化时拼一次并转小写；
 * 每次按键只做一遍 includes 扫描，凑够 limit 条就停。5000 单时每次按键 < 2 ms。
 * 只列可以折算的订单：有金额、币种认得出、且不是人民币。
 */
import type { ApiOrder } from "./ordersApi.ts";
import { normalizeCurrency } from "../fx/currencyCode.ts";
import { notedName } from "../../shared/domain/orderNote.ts";

export type OrderPickEntry = {
  order: ApiOrder;
  /** 商品名（或备注 / 单号）——下拉和选中后显示的标题。 */
  title: string;
  currency: string;
  /** lower-cased search text */
  hay: string;
};

/** "18.0000" → "18"; "1299.5000" → "1299.5" (numeric(18,4) from the server). */
export function trimAmount(amount: string | number | null | undefined): string {
  if (amount == null || amount === "") return "";
  const n = Number(amount);
  return Number.isFinite(n) ? String(n) : String(amount);
}

export function orderTitle(o: ApiOrder): string {
  const item = o.items?.find((i) => i.name?.trim())?.name.trim();
  return item || notedName(o.notes) || o.orderNo || o.platform || "订单";
}

/** Orders that can be converted to CNY, newest first. */
export function buildOrderPickIndex(orders: ApiOrder[]): OrderPickEntry[] {
  const out: OrderPickEntry[] = [];
  for (const o of orders) {
    const currency = normalizeCurrency(o.currency);
    if (!currency || currency === "CNY") continue;
    if (o.amount == null || o.amount === "" || !Number.isFinite(Number(o.amount))) continue;
    if (/取消/.test(o.status || "")) continue;
    const title = orderTitle(o);
    const tracking = (o.packages || []).map((p) => p.trackingNo || "").join(" ");
    const hay = [title, o.orderNo, o.platform, o.notes, o.remark, tracking, currency]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    out.push({ order: o, title, currency, hay });
  }
  out.sort((a, b) => orderTime(b.order) - orderTime(a.order));
  return out;
}

export function orderTime(o: ApiOrder): number {
  const t = Date.parse(o.orderedAt || o.createdAt || "");
  return Number.isFinite(t) ? t : 0;
}

/**
 * Entries whose text contains every space-separated word of `query` (any order,
 * case-insensitive). Empty query → the newest `limit` orders.
 */
export function searchOrderPick(index: OrderPickEntry[], query: string, limit = 8): OrderPickEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return index.slice(0, limit);
  const out: OrderPickEntry[] = [];
  for (const e of index) {
    let hit = true;
    for (const w of words) {
      if (!e.hay.includes(w)) {
        hit = false;
        break;
      }
    }
    if (hit) {
      out.push(e);
      if (out.length >= limit) break;
    }
  }
  return out;
}
