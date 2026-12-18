/** v2.37.0 标签小圆角块（清单、我的转运、订单详情、设置里共用）。 */
import type { ShipmentCategory, ShipmentTag } from "../types.ts";

export function TagChip({ tag, size = "sm" }: { tag: Pick<ShipmentTag, "name" | "color" | "icon">; size?: "sm" | "md" }) {
  return (
    <span className="tag-chip" data-color={tag.color} data-size={size === "md" ? "md" : undefined} title={`标签：${tag.name}`}>
      {tag.icon ? (
        <span className="tag-chip-icon" aria-hidden="true">
          {tag.icon}
        </span>
      ) : null}
      {tag.name}
    </span>
  );
}

/** v2.47.0 货物分类小块（二级名字，颜色跟一级；悬停看完整路径）。 */
export function CategoryChip({ category, size = "sm" }: { category: Pick<ShipmentCategory, "name" | "path" | "color">; size?: "sm" | "md" }) {
  return (
    <span className="tag-chip cat-chip" data-color={category.color} data-size={size === "md" ? "md" : undefined} title={`货物分类：${category.path}`}>
      {category.name}
    </span>
  );
}

/**
 * 一行标签；放不下的折成「+N」（max 个之后）。v2.47.0 有货物分类的先放分类（设计稿：1 个分类 + 最多 3 个转运标签）。
 */
export function TagChips({ tags, max = 3, category }: { tags?: ShipmentTag[]; max?: number; category?: ShipmentCategory }) {
  if (!tags?.length && !category) return null;
  const list = tags || [];
  const shown = list.slice(0, max);
  const rest = list.length - shown.length;
  const label = [category ? `分类：${category.path}` : "", list.length ? `标签：${list.map((t) => t.name).join("、")}` : ""].filter(Boolean).join("；");
  return (
    <span className="tag-chips" aria-label={label}>
      {category ? <CategoryChip category={category} /> : null}
      {shown.map((t) => (
        <TagChip key={t.id} tag={t} />
      ))}
      {rest > 0 ? (
        <span className="tag-chip tag-chip-more" title={list.slice(max).map((t) => t.name).join("、")}>
          +{rest}
        </span>
      ) : null}
    </span>
  );
}

/** 色块（选颜色、设置列表里用） */
export function TagDot({ color }: { color: string }) {
  return <span className="tag-dot" data-color={color} aria-hidden="true" />;
}
