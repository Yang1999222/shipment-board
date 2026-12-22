/** v3 品牌接口（M8）。没有成本和利润字段。 */
import type { BrandView } from "./stock.ts";

export type BrandRow = BrandView & { /** 自动认出来的，用户还没改过 */ auto: boolean };
export type BrandsData = {
  ok: true;
  brands: BrandRow[];
  /** 用户说过「这不是品牌」的词 */
  ignored: { id: string; name: string }[];
  /** 没认出品牌的件数 */
  unbranded: number;
  /** 全局默认压货天数 */
  unsoldDays: number;
};
export type BrandPatch = { name?: string; aliases?: string[] | string; unsoldDays?: number | string | null };
/** 三选一：brandId（null = 不标品牌）、name（没有就新建）、auto（改回自动认） */
export type SetBrandBody = { unitIds: string[]; brandId?: string | null; name?: string; auto?: boolean };
export type SetBrandResult = { ok: true; units: number; brand: { id: string; name: string } | null };
