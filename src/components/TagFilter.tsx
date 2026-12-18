/** v2.37.0 按标签筛选（清单的「更多筛选」里）：全部 / 每个标签 / 未打标签。 */
import { TAG_FILTER_ALL, TAG_FILTER_NONE, type TagOption } from "../lib/shipmentTags.ts";
import { TagDot } from "./TagChips.tsx";

export function TagFilter({
  options,
  none,
  value,
  onChange,
}: {
  options: TagOption[];
  none: number;
  value: string;
  onChange: (tag: string) => void;
}) {
  if (!options.length) return null;
  return (
    <div className="platform-filters tag-filters" role="group" aria-label="按标签筛选">
      <button type="button" aria-pressed={value === TAG_FILTER_ALL} onClick={() => onChange(TAG_FILTER_ALL)}>
        全部标签
      </button>
      {options.map((t) => (
        <button key={t.id} type="button" aria-pressed={value === t.id} onClick={() => onChange(t.id)} title={t.name}>
          <TagDot color={t.color} />
          {t.name}
          <span className="tag-filter-n">{t.count}</span>
        </button>
      ))}
      {none ? (
        <button type="button" aria-pressed={value === TAG_FILTER_NONE} onClick={() => onChange(TAG_FILTER_NONE)}>
          未打标签
          <span className="tag-filter-n">{none}</span>
        </button>
      ) : null}
    </div>
  );
}
