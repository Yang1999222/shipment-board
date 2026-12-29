import type { CostView } from "../../shared/domain/costs.ts";
import { currencySymbol } from "./warehousesApi.ts";

/** 北京时间的今天。 */
export function todayBeijing(nowMs = Date.now()): string {
  return new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** 「JP¥3,200（约 ¥150.20）」 */
export function costText(c: Pick<CostView, "amount" | "currency" | "cny">): string {
  const n = Number(c.amount).toLocaleString("en-US", { maximumFractionDigits: 4 });
  const cny = c.currency === "CNY" ? "" : c.cny ? `（约 ¥${Number(c.cny).toFixed(2)}）` : "（没有汇率，暂未折算）";
  return `${currencySymbol(c.currency)}${n}${cny}`;
}
