import type { Shipment } from "../types.ts";

export function BoardSearch({
  value,
  onChange,
  resultCount,
  totalCount,
  exact = [],
  onOpenExact,
}: {
  value: string;
  onChange: (next: string) => void;
  resultCount: number;
  totalCount: number;
  /** v2.26.0 单号完全一致的运单：搜索框下给「打开运单」，按 Enter 打开第一票 */
  exact?: Shipment[];
  onOpenExact?: (pageId: string) => void;
}) {
  const open = (s: Shipment) => onOpenExact?.(s.pageId || s.id);
  const active = value.trim().length > 0;
  return (
    <div className="board-search" role="search">
      <label className="board-search-label" htmlFor="board-search-input">
        搜索运单
      </label>
      <div className="board-search-row">
        <input
          id="board-search-input"
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="商品名 / 平台 / 运单号 / 订单号 / 备注"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && exact.length && onOpenExact && !e.nativeEvent.isComposing) {
              e.preventDefault();
              open(exact[0]!);
            }
          }}
        />
        {active ? (
          <button
            type="button"
            className="board-search-clear"
            onClick={() => onChange("")}
          >
            清除
          </button>
        ) : null}
      </div>
      {active && exact.length && onOpenExact ? (
        <div className="board-search-exact" role="status">
          <span>
            {exact.length === 1
              ? "单号完全一致 · 按 Enter 直接打开"
              : `有 ${exact.length} 票是这个单号（可能重复录入）· 按 Enter 打开第一票`}
          </span>
          <span className="board-search-exact-btns">
            {exact.slice(0, 4).map((s, i) => (
              <button key={s.pageId || s.id} type="button" className="btn-primary btn-sm" onClick={() => open(s)}>
                {exact.length === 1 ? "打开运单" : `打开第 ${i + 1} 票 · ${s.platform || "未知平台"}`}
              </button>
            ))}
          </span>
        </div>
      ) : null}
      {active ? (
        <p className="board-search-meta" aria-live="polite">
          匹配 {resultCount} / {totalCount} 运单卡
        </p>
      ) : null}
    </div>
  );
}
