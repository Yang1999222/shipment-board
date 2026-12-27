/**
 * v2.47.0 货物分类：读写 /api/categories，并把分类挂到运单上（s.category）。
 * 分类列表用 react-query（CATEGORIES_KEY）缓存；改了分类后 invalidate，归类后再刷新订单列表（订单带 categoryId）。
 */
import { useQuery } from "@tanstack/react-query";
import { boardFetch, boardSend } from "./boardFetch.ts";
import { countBoardUnits } from "./boardUnits.ts";
import { categoryColor, categoryPath, CATEGORY_FILTER_NONE, CATEGORY_FILTER_TODO, categoryTree, matchesCategoryFilter, waitsForCategory } from "../domain/categories.ts";
import type { Shipment, ShipmentCategory } from "../types.ts";

export { CATEGORY_FILTER_NONE, CATEGORY_FILTER_TODO, CATEGORY_TOP_MAX, CATEGORY_NAME_MAX, categoryTree, categoryPath } from "../domain/categories.ts";

export type BoardCategory = {
  id: string;
  parentId: string | null;
  name: string;
  color: string;
  sortOrder: number;
  keywords: string[];
  auto: boolean;
  count: number;
  /** v3.1 上架几天没卖出算压货；null = 用上一级的 */
  unsoldDays: number | null;
};

/** uncategorized：还等着归类的单数；leftOut：人设成未分类的订单 id */
export type CategoriesData = { categories: BoardCategory[]; uncategorized: number; leftOut: string[]; total: number };

export const CATEGORIES_KEY = ["categories"] as const;

type Fail = { ok: false; message: string; code?: string; count?: number };

async function readJson<T>(res: Response, what: string): Promise<({ ok: true } & T) | Fail> {
  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    return { ok: false, message: `${what}失败（HTTP ${res.status}）` };
  }
  if (!res.ok || data.ok === false) {
    return {
      ok: false,
      message: String(data.message || `${what}失败（HTTP ${res.status}）`),
      code: data.code as string | undefined,
      count: typeof data.count === "number" ? data.count : undefined,
    };
  }
  return { ...(data as T), ok: true };
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const url = (id: string, tail = "") => `/api/categories/${encodeURIComponent(id)}${tail}`;

export async function fetchCategories(): Promise<CategoriesData> {
  const res = await boardFetch("/api/categories", { cache: "no-store" });
  if (!res.ok) throw new Error(`读取货物分类失败：HTTP ${res.status}`);
  const d = (await res.json()) as CategoriesData;
  return { categories: d.categories || [], uncategorized: d.uncategorized || 0, leftOut: d.leftOut || [], total: d.total || 0 };
}

export function useCategories(enabled = true) {
  return useQuery({ queryKey: CATEGORIES_KEY, queryFn: fetchCategories, enabled, staleTime: 60_000 });
}

export const createCategory = async (body: { name: string; parentId?: string | null; color?: string; keywords?: string }) =>
  readJson<{ category: BoardCategory; classified: number }>(await boardSend("/api/categories", json("POST", body)), "新建分类");
export const updateCategory = async (id: string, patch: { name?: string; color?: string; keywords?: string | string[]; auto?: boolean; unsoldDays?: string | null }) =>
  readJson<{ category: BoardCategory; classified: number }>(await boardSend(url(id), json("PUT", patch)), "保存分类");
/** moveTo：不给 = 先问（有单时返回 has_orders）；二级 id；null = 放回未分类 */
export const deleteCategory = async (id: string, moveTo?: string | null) =>
  readJson<{ moved: number }>(await boardSend(url(id), moveTo === undefined ? { method: "DELETE" } : json("DELETE", { moveTo })), "删除分类");
export const mergeCategory = async (id: string, into: string) =>
  readJson<{ moved: number }>(await boardSend(url(id, "/merge"), json("POST", { into })), "合并分类");
export const reorderCategories = async (parentId: string | null, ids: string[]) =>
  readJson<object>(await boardSend("/api/categories/reorder", json("POST", { parentId, ids })), "调整顺序");
export const applyCategory = async (orderIds: string[], categoryId: string | null) =>
  readJson<{ changed: number }>(await boardSend("/api/categories/apply", json("POST", { orderIds, categoryId })), "归类");
export const setOrderCategory = async (orderId: string, categoryId: string | null) =>
  readJson<{ changed: number }>(await boardSend(`/api/orders/${encodeURIComponent(orderId)}/category`, json("PUT", { categoryId })), "保存分类");
export type PresetPreview = {
  tops: { name: string; color: string; isNew: boolean; orders: number; children: { name: string; isNew: boolean; newKeywords: number; orders: number }[] }[];
  added: number;
  skipped: number;
  keywords: number;
  classified: number;
  left: number;
};
/** 加常用分类会加什么、大概归上多少单（只看，不改）。withKeywords = 同名分类也补上缺的关键词 */
export const fetchPresetPreview = async (withKeywords = false) =>
  readJson<PresetPreview>(await boardFetch(`/api/categories/presets${withKeywords ? "?keywords=1" : ""}`, { cache: "no-store" }), "查看常用分类");
export const addCategoryPresets = async (withKeywords = false) =>
  readJson<{ added: number; skipped: number; keywords: number; classified: number }>(
    await boardSend("/api/categories/presets", json("POST", withKeywords ? { keywords: true } : {})),
    "添加常用分类",
  );
export const autoApplyCategories = async () =>
  readJson<{ classified: number }>(await boardSend("/api/categories/auto-apply", { method: "POST" }), "按关键词归类");

/** 给运单挂上分类（名字、路径、颜色）；没分类或分类不在了的原样返回。 */
export function attachCategories(shipments: Shipment[], list: BoardCategory[] | undefined): Shipment[] {
  if (!list?.length) return shipments;
  const cache = new Map<string, ShipmentCategory | null>();
  return shipments.map((s) => {
    if (!s.categoryId) return s;
    let c = cache.get(s.categoryId);
    if (c === undefined) {
      const hit = list.find((x) => x.id === s.categoryId);
      c = hit ? { id: hit.id, name: hit.name, path: categoryPath(list, hit.id), color: categoryColor(list, hit.id), parentId: hit.parentId } : null;
      cache.set(s.categoryId, c);
    }
    return c ? { ...s, category: c } : s;
  });
}

export type CategoryOption = { id: string; label: string; color: string; count: number; depth: 0 | 1 };

/** 这票的订单还等着归类吗（和服务端数「没有分类」用同一个判断） */
export function shipmentWaits(s: Shipment, leftOut: ReadonlySet<string>): boolean {
  return Boolean(s.serverOrderId) && waitsForCategory({ id: s.serverOrderId!, categoryId: s.categoryId, status: s.orderStatus }, leftOut);
}

/**
 * 筛选选项（这批运单里的票数）：一级（含下面全部）+ 用到的二级；none = 未分类票数。
 * todo = 待分类的单数（一单几个包裹算一单），选着「待分类」才算，别的时候是 null。
 */
export function categoryOptions(shipments: Shipment[], list: BoardCategory[] | undefined, selected = "", leftOut: ReadonlySet<string> = new Set()): { options: CategoryOption[]; none: number; todo: number | null } {
  const counts = new Map<string, number>();
  let none = 0;
  for (const s of shipments) {
    const c = s.category;
    if (!c) {
      none += 1;
      continue;
    }
    counts.set(c.id, (counts.get(c.id) || 0) + 1);
    if (c.parentId) counts.set(c.parentId, (counts.get(c.parentId) || 0) + 1);
  }
  const options: CategoryOption[] = [];
  for (const { node, children } of categoryTree(list || [])) {
    if (!counts.has(node.id) && node.id !== selected && !children.some((k) => k.id === selected)) continue;
    options.push({ id: node.id, label: node.name, color: node.color, count: counts.get(node.id) || 0, depth: 0 });
    for (const k of children) {
      if (!counts.has(k.id) && k.id !== selected) continue;
      options.push({ id: k.id, label: k.name, color: node.color, count: counts.get(k.id) || 0, depth: 1 });
    }
  }
  return { options, none, todo: selected === CATEGORY_FILTER_TODO ? countBoardUnits(shipments.filter((s) => shipmentWaits(s, leftOut))).orderCount : null };
}

export function matchesShipmentCategory(s: Shipment, filter: string, list: BoardCategory[] | undefined, leftOut: ReadonlySet<string> = new Set()): boolean {
  if (!filter) return true;
  if (filter === CATEGORY_FILTER_NONE) return !s.category;
  if (filter === CATEGORY_FILTER_TODO) return shipmentWaits(s, leftOut);
  return matchesCategoryFilter(s.category?.id, filter, list || []);
}
