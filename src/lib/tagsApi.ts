/**
 * v2.37.0 标签与分类：读写 /api/tags。
 * 标签列表用 react-query（键 TAGS_KEY）缓存；改了标签后 invalidate 这个键，
 * 打 / 去标签后再刷新订单列表（订单带 tagIds）。
 */
import { useQuery } from "@tanstack/react-query";
import { boardFetch, boardSend } from "./boardFetch.ts";
import type { ShipmentTag } from "../types.ts";

export { attachTags, matchesTagFilter, tagText, TAG_FILTER_ALL, TAG_FILTER_NONE } from "./shipmentTags.ts";
export { TAG_COLORS, ORDER_TAG_MAX, TAG_NAME_MAX, type TagColor } from "../domain/tags.ts";

export type BoardTag = ShipmentTag & {
  sortOrder: number;
  count: number;
  /** v2.44.0 自动识别关键词 / 开关 */
  keywords?: string[];
  auto?: boolean;
};

export const TAGS_KEY = ["tags"] as const;

type Fail = { ok: false; message: string; code?: string };

async function readJson<T>(res: Response, what: string): Promise<({ ok: true } & T) | Fail> {
  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    return { ok: false, message: `${what}失败（HTTP ${res.status}）` };
  }
  if (!res.ok || data.ok === false) {
    return { ok: false, message: String(data.message || `${what}失败（HTTP ${res.status}）`), code: data.code as string | undefined };
  }
  return { ...(data as T), ok: true };
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export async function fetchTags(): Promise<BoardTag[]> {
  const res = await boardFetch("/api/tags", { cache: "no-store" });
  if (!res.ok) throw new Error(`读取标签失败：HTTP ${res.status}`);
  return ((await res.json()) as { tags: BoardTag[] }).tags;
}

export function useTags(enabled = true) {
  return useQuery({ queryKey: TAGS_KEY, queryFn: fetchTags, enabled, staleTime: 60_000 });
}

export async function createTag(name: string, color?: string) {
  return readJson<{ tag: BoardTag }>(await boardSend("/api/tags", json("POST", { name, color })), "新建标签");
}

export async function updateTag(id: string, patch: { name?: string; color?: string; keywords?: string[] | string; auto?: boolean }) {
  return readJson<{ tag: BoardTag; tagged?: number }>(await boardSend(`/api/tags/${encodeURIComponent(id)}`, json("PUT", patch)), "保存标签");
}

export async function deleteTag(id: string) {
  return readJson<{ removedFrom: number }>(await boardSend(`/api/tags/${encodeURIComponent(id)}`, { method: "DELETE" }), "删除标签");
}

export async function reorderTags(ids: string[]) {
  return readJson<{ tags: BoardTag[] }>(await boardSend("/api/tags/reorder", json("POST", { ids })), "调整顺序");
}

export async function setOrderTags(orderId: string, tagIds: string[]) {
  return readJson<{ tagIds: string[] }>(await boardSend(`/api/orders/${encodeURIComponent(orderId)}/tags`, json("PUT", { tagIds })), "保存标签");
}

export async function applyTag(tagId: string, orderIds: string[], on: boolean) {
  return readJson<{ changed: number; skipped: number }>(
    await boardSend(`/api/tags/${encodeURIComponent(tagId)}/orders`, json("POST", { orderIds, on })),
    on ? "打标签" : "去标签",
  );
}

/** v2.44.0 一键加常用转运标签（带电、易碎、需加固、液体、需合箱、已保价） */
export async function addShippingPresets() {
  return readJson<{ added: number; linked: number; tagged: number }>(await boardSend("/api/tags/presets", { method: "POST" }), "添加常用转运标签");
}

/** v2.44.0 按关键词把全部订单识别一遍 */
export async function autoApplyTags() {
  return readJson<{ tagged: number; orders: number }>(await boardSend("/api/tags/auto-apply", { method: "POST" }), "按规则识别");
}
