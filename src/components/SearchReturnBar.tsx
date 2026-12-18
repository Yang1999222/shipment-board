import { matchNav } from "../lib/globalSearch.ts";

/**
 * v2.25.0 运单详情「来自搜索」返回条（Stitch「运单详情 · 来自搜索」）：
 * 返回搜索结果（保留关键词和选中项）· 第 i / n 条匹配 · 上一条 / 下一条 · ×。
 * 只在从全局搜索打开的运单上出现。
 */
export function SearchReturnBar({
  query,
  ids,
  current,
  onBack,
  onGo,
  onClose,
}: {
  query: string;
  ids: string[];
  current: string;
  onBack: () => void;
  onGo: (pageId: string) => void;
  onClose: () => void;
}) {
  const nav = matchNav(ids, current);
  if (nav.index < 0) return null;
  return (
    <div className="search-return" role="navigation" aria-label="来自搜索">
      <button type="button" className="search-return-back" onClick={onBack}>
        ← 返回搜索结果
      </button>
      <span className="search-return-q">
        来自搜索：<code>{query}</code>
      </span>
      <span className="search-return-nav">
        <span className="search-return-count">
          第 {nav.index + 1} / {nav.total} 条匹配
        </span>
        <button type="button" aria-label="上一条匹配" disabled={!nav.prev} onClick={() => nav.prev && onGo(nav.prev)}>
          ‹
        </button>
        <button type="button" aria-label="下一条匹配" disabled={!nav.next} onClick={() => nav.next && onGo(nav.next)}>
          ›
        </button>
        <button type="button" aria-label="关闭返回条" className="search-return-x" onClick={onClose}>
          ×
        </button>
      </span>
    </div>
  );
}
