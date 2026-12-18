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
