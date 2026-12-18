import { useId, useMemo, useState } from "react";

export type PickOption = { id: string; label: string };

const SHOWN = 30;

/**
 * Pick one or several of thousands of options (v2.6.1). A <select> or a
 * checkbox list of every package rendered 5000–6000 rows on 录入与运维
 * (23k DOM nodes, ~1 s to open at 5000 orders): this shows the chosen ones
 * plus the first 30 matches of what is typed.
 */
export function SearchPick({
  options,
  selected,
  onChange,
  multiple = false,
  disabled = false,
  label,
  placeholder = "输入单号、订单号或平台搜索",
}: {
  options: PickOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  multiple?: boolean;
  disabled?: boolean;
  label: string;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const inputId = useId();
  // Lower-cased once per option list, not per keystroke.
  const hay = useMemo(() => options.map((o) => o.label.toLowerCase()), [options]);
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const { shown, total } = useMemo(() => {
    const picked = new Set(selected);
    const out: PickOption[] = [];
    let n = 0;
    for (let i = 0; i < options.length; i++) {
      if (picked.has(options[i]!.id)) continue;
      const h = hay[i]!;
      if (words.length && !words.every((w) => h.includes(w))) continue;
      n++;
      if (out.length < SHOWN) out.push(options[i]!);
    }
    return { shown: out, total: n };
    // words is derived from query
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, hay, query, selected]);

  const choose = (id: string) => {
    if (multiple) onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else onChange(selected[0] === id ? [] : [id]);
  };

  return (
    <div className="search-pick">
      <label className="search-pick-label" htmlFor={inputId}>
        {label}
      </label>
      {selected.length ? (
        <ul className="search-pick-chosen" aria-label="已选">
          {selected.map((id) => (
            <li key={id}>
              <span>{byId.get(id)?.label ?? id}</span>
              <button type="button" aria-label="取消选择" disabled={disabled} onClick={() => choose(id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <input
        id={inputId}
        type="search"
        value={query}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => setQuery(e.target.value)}
      />
      {shown.length ? (
        <ul className="search-pick-list" role="listbox" aria-multiselectable={multiple || undefined}>
          {shown.map((o) => (
            <li key={o.id}>
              <button type="button" role="option" aria-selected={false} disabled={disabled} onClick={() => choose(o.id)}>
                {multiple ? "＋ " : ""}
                {o.label}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">{options.length ? "没有匹配的，换个关键词试试。" : "暂无可选。"}</p>
      )}
      {total > shown.length ? (
        <p className="field-hint">
          共 {total} 个匹配，只显示前 {SHOWN} 个；输入单号或订单号缩小范围。
        </p>
      ) : null}
    </div>
  );
}
