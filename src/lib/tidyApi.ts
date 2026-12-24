/** 数据整理：个数从服务端来；「先不管」记在这台电脑的浏览器里。 */
import type { TidySummary } from "../../shared/contracts/tidy.ts";
import type { TidyHidden } from "../../shared/domain/tidy.ts";
import { boardFetch } from "./boardFetch.ts";
import { TRADE_KEY } from "./stockApi.ts";

/** 以 TRADE_KEY 开头：改完一项，别的个数一起刷新 */
export const TIDY_KEY = [...TRADE_KEY, "tidy"] as const;

export async function fetchTidy(): Promise<Pick<TidySummary, "items" | "missed">> {
  const res = await boardFetch("/api/tidy", { cache: "no-store" });
  const d = (await res.json().catch(() => ({}))) as Partial<TidySummary> & { message?: string };
  if (!res.ok || !d.items) throw new Error(d.message || `HTTP ${res.status}`);
  return { items: d.items, missed: d.missed ?? [] };
}

const KEY = "wuliu-tidy-hidden-v1";

export function readTidyHidden(): TidyHidden {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as TidyHidden) : {};
  } catch {
    return {};
  }
}

export function writeTidyHidden(v: TidyHidden): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* 存不了就只在这次有效 */
  }
}
