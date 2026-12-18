/** v2.37.0 运单上的标签：挂名字和颜色、搜索文字、筛选（纯函数，不碰网络）。 */
import type { Shipment, ShipmentTag } from "../types.ts";

type TagLike = ShipmentTag & { sortOrder?: number };

/**
 * 给运单挂上标签名字和颜色（App 里算一次，清单、我的转运、搜索都读 s.tags）。
 * 没标签的运单原样返回（对象不变，别处按对象做的缓存不失效）。
 */
export function attachTags(shipments: Shipment[], tags: TagLike[] | undefined): Shipment[] {
  if (!tags?.length) return shipments;
  const byId = new Map(tags.map((t) => [t.id, t]));
  const cache = new Map<string, ShipmentTag[]>();
  return shipments.map((s) => {
    if (!s.tagIds?.length) return s;
    const key = s.tagIds.join(",");
    let list = cache.get(key);
    if (!list) {
      list = s.tagIds
        .map((id) => byId.get(id))
        .filter((t): t is TagLike => Boolean(t))
        .map((t) => ({ id: t.id, name: t.name, color: t.color, preset: t.preset ?? null, icon: t.icon ?? null }));
      cache.set(key, list);
    }
    return list.length ? { ...s, tags: list } : s;
  });
}

/** 搜索用：标签名（v2.47.0 加上货物分类路径）连成一串 */
export function tagText(s: Shipment): string {
  const parts = s.tags?.length ? s.tags.map((t) => t.name) : [];
  if (s.category) parts.unshift(s.category.path.replace(" › ", " "));
  return parts.join(" ");
}

/** 标签筛选：「""」= 全部，「__none」= 没打标签的，其余 = 标签 id */
export const TAG_FILTER_ALL = "";
export const TAG_FILTER_NONE = "__none";

export function matchesTagFilter(s: Shipment, tag: string): boolean {
  if (tag === TAG_FILTER_ALL) return true;
  if (tag === TAG_FILTER_NONE) return !s.tags?.length;
  return Boolean(s.tags?.some((t) => t.id === tag));
}

export type TagOption = ShipmentTag & { count: number };

/**
 * 筛选里列哪些标签：按标签顺序，只列这批运单里用到的（选中的那个即使 0 票也留着）；
 * none = 没打标签的运单数。同一单拆成几票时按票数算（和清单的条数一致）。
 */
export function tagOptions(
  shipments: Shipment[],
  tags: TagLike[] | undefined,
  selected = "",
): { options: TagOption[]; none: number } {
  const counts = new Map<string, number>();
  let none = 0;
  for (const s of shipments) {
    if (!s.tags?.length) none += 1;
    else for (const t of s.tags) counts.set(t.id, (counts.get(t.id) || 0) + 1);
  }
  const options = (tags || [])
    .filter((t) => counts.has(t.id) || t.id === selected)
    .map((t) => ({ id: t.id, name: t.name, color: t.color, count: counts.get(t.id) || 0 }));
  return { options, none };
}
