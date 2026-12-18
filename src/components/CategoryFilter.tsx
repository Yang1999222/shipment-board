/** v2.47.0 按货物分类筛选（清单的「更多筛选」里）：全部 / 一级（含下面全部）/ 二级 / 未分类。 */
import { CATEGORY_FILTER_NONE, type CategoryOption } from "../lib/categoriesApi.ts";
import { TagDot } from "./TagChips.tsx";

export function CategoryFilter({
  options,
  none,
  value,
  onChange,
}: {
  options: CategoryOption[];
  none: number;
  value: string;
  onChange: (id: string) => void;
}) {
  if (!options.length && value !== CATEGORY_FILTER_NONE) return null;
  return (
    <div className="platform-filters tag-filters cat-filters" role="group" aria-label="按货物分类筛选">
      <button type="button" aria-pressed={!value} onClick={() => onChange("")}>
        全部分类
      </button>
      {options.map((c) => (
        <button key={c.id} type="button" data-depth={c.depth} aria-pressed={value === c.id} onClick={() => onChange(c.id)} title={c.label}>
          {c.depth === 0 ? <TagDot color={c.color} /> : <span className="cat-filter-sub" aria-hidden="true">›</span>}
          {c.label}
          <span className="tag-filter-n">{c.count}</span>
        </button>
      ))}
      <button type="button" aria-pressed={value === CATEGORY_FILTER_NONE} onClick={() => onChange(CATEGORY_FILTER_NONE)} data-tone="amber">
        未分类
        <span className="tag-filter-n">{none}</span>
      </button>
    </div>
  );
}
