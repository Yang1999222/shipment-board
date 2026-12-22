/** v3 品牌：读写 /api/brands，给货定品牌。改完品牌，进销存的查询（key 以 "trade" 开头）一起刷新。 */
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { BrandPatch, BrandsData, SetBrandBody, SetBrandResult } from "../../shared/contracts/brands.ts";
import { boardFetch } from "./boardFetch.ts";

export type { BrandRow, BrandsData } from "../../shared/contracts/brands.ts";
export const BRANDS_KEY = ["brands"] as const;

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await boardFetch(path, { method, cache: "no-store", ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `没成功（HTTP ${res.status}）`);
  return data;
}
const url = (id: string, tail = "") => `/api/brands/${encodeURIComponent(id)}${tail}`;

export const fetchBrands = () => call<BrandsData>("/api/brands");
export const useBrands = (enabled = true) => useQuery({ queryKey: BRANDS_KEY, queryFn: fetchBrands, enabled, staleTime: 60_000 });
export const createBrand = (body: BrandPatch) => call<BrandsData>("/api/brands", "POST", body);
export const updateBrand = (id: string, body: BrandPatch) => call<BrandsData>(url(id), "PUT", body);
export const mergeBrand = (id: string, into: string) => call<BrandsData & { moved: number }>(url(id, "/merge"), "POST", { into });
export const ignoreBrand = (id: string) => call<BrandsData>(url(id, "/ignore"), "POST", {});
export const restoreBrand = (id: string) => call<BrandsData>(url(id, "/restore"), "POST", {});
export const setProductBrand = (body: SetBrandBody) => call<SetBrandResult>("/api/stock/brand", "POST", body);

/** 全局默认压货天数：和「发货几天算已实现」存在一起，先读再写，别把另一个改掉。 */
export async function saveUnsoldDays(unsoldDays: number): Promise<void> {
  const cur = await call<{ realizeDays: number }>("/api/stock/settings");
  await call("/api/stock/settings", "PUT", { realizeDays: cur.realizeDays, unsoldDays });
}

export async function refreshBrands(qc: QueryClient, data?: BrandsData): Promise<void> {
  if (data) qc.setQueryData(BRANDS_KEY, data);
  await Promise.all([data ? null : qc.invalidateQueries({ queryKey: BRANDS_KEY }), qc.invalidateQueries({ queryKey: ["trade"] })]);
}
