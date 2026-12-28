import { packedGoods, type Packed } from "../../shared/domain/packed.ts";
import type { Shipment } from "../types.ts";
import { isPlausibleItemName } from "./displayName.ts";
import { numberFormat } from "./intlCache.ts";

/** Pull a product label from Notion-style `商品｜平台｜订单` or plain notes. */
export function extractProductName(
  raw: string | null | undefined,
): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const first = (s.split(/[｜|]/)[0] || "").trim();
  if (first && isPlausibleItemName(first)) return first;
  if (isPlausibleItemName(s)) return s;
  return "";
}

export function resolveTicketTitle(input: {
  itemName?: string | null;
  notes?: string | null;
  platform?: string | null;
  orderNo?: string | null;
  maxLen?: number;
}): { title: string; product: string } {
  // Real product only — never fill with platform｜orderNo (that belongs in title).
  const product =
    extractProductName(input.itemName) ||
    extractProductName(input.notes) ||
    "";
  const fallback =
    [input.platform, input.orderNo].filter(Boolean).join("｜") || "未命名订单";
  const raw = product || fallback;
  const max = input.maxLen ?? 48;
  const title = raw.length <= max ? raw : `${raw.slice(0, max - 1)}…`;
  return { title, product };
}

/** 分过的单，这个包裹的一行怎么写：只写它自己装的几样、几件；还没分到东西的，写还没分出去的。没分过的返回 null，照旧写整单的。 */
export function packedView(
  items: readonly { id: string; name: string }[] | undefined,
  of: Packed | undefined,
): Required<Pick<Shipment, "name" | "item" | "products" | "expectedItemUnits" | "packed">> | null {
  const goods = packedGoods(items ?? [], of);
  if (!goods) return null;
  // 同一样记了几行的，名字只写一遍
  const products = [...new Set(goods.map((g) => g.item.name.trim() || "未命名商品"))];
  const names = products.map((p) => extractProductName(p) || p);
  const units = goods.reduce((n, g) => n + g.quantity, 0);
  const more = names.length > 1 ? ` 等 ${names.length} 样` : "";
  const max = 48 - more.length;
  const first = names[0]!;
  return {
    name: (first.length <= max ? first : `${first.slice(0, max - 1)}…`) + more,
    item: names.join("、"),
    products,
    expectedItemUnits: units,
    packed: { itemIds: goods.map((g) => g.item.id), units, ...(of?.contents ? {} : { left: true }) },
  };
}

/** 「装 2 样 3 件」「没选包裹 1 件」；没分过的是空的 */
export function packedText(s: Pick<Shipment, "packed" | "products">): string {
  const p = s.packed;
  if (!p) return "";
  const kinds = s.products?.length ?? 1;
  return `${p.left ? "没选包裹" : "装"} ${kinds > 1 ? `${kinds} 样 ` : ""}${p.units} 件`;
}

/** 分过的包裹旁边写金额：钱是整单的，同一单的几行都是这个数，标明了才不会一行一行加起来。 */
export const orderMoney = (s: Pick<Shipment, "packed">, money: string): string => (s.packed && money ? `整单 ${money}` : money);

// Built once: called for every order on each list build.
const MONEY_0DP = numberFormat("zh-CN", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const MONEY_2DP = numberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Format order amount for board / detail (Asia-friendly symbols). */
export function formatMoney(
  amount: string | number | null | undefined,
  currency?: string | null,
): string {
  if (amount === null || amount === undefined || amount === "") return "";
  const raw = String(amount).trim();
  // Already formatted like "USD 219.99"
  if (/^[A-Z]{3}\s/.test(raw) || /^[¥$€]/.test(raw)) return raw;
  const n = typeof amount === "number" ? amount : Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n)) return raw;
  const cur = String(currency || "").trim().toUpperCase();
  const zeroDec = cur === "JPY" || cur === "KRW" || cur === "VND";
  const formatted = (zeroDec ? MONEY_0DP : MONEY_2DP).format(n);
  if (cur === "JPY" || cur === "CNY") return `¥${formatted}`;
  if (cur === "USD") return `$${formatted}`;
  if (cur === "EUR") return `€${formatted}`;
  if (cur) return `${cur} ${formatted}`;
  return formatted;
}
