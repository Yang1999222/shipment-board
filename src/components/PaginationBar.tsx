import { pageWindow } from "../lib/pageWindow.ts";

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize,
  onChange,
  label = "清单",
  unitHint,
  unit = "条台账记录",
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onChange: (page: number) => void;
  label?: string;
  /** e.g. "12 运单卡 · 9 单" — clarifies list unit (plan §3.2). */
  unitHint?: string;
  /** 数的是什么：默认「条台账记录」 */
  unit?: string;
}) {
  if (totalItems <= pageSize && totalPages <= 1) {
    return (
      <div className="pager pager-single" aria-live="polite">
        显示 {totalItems} / {totalItems} {unit}
      </div>
    );
  }

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(totalItems, page * pageSize);
  const shown = Math.max(0, end - start + 1);

  return (
    <nav className="pager" aria-label={`${label}翻页`}>
      <p className="pager-meta" aria-live="polite">
        显示 {shown} / {totalItems} {unit} · 第 {page} / {totalPages} 页
        {unitHint ? ` · ${unitHint}` : ""}
      </p>
      <div className="pager-actions">
        <button
          type="button"
          className="btn-ghost"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          上一页
        </button>
        {pageWindow(page, totalPages).map((p, i) =>
          p === "…" ? (
            <span key={`gap-${i}`} className="pager-gap" aria-hidden="true">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              className="pager-num"
              aria-current={p === page ? "page" : undefined}
              aria-label={`第 ${p} 页`}
              onClick={() => onChange(p)}
            >
              {p}
            </button>
          ),
        )}
        <button
          type="button"
          className="btn-ghost"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          下一页
        </button>
      </div>
    </nav>
  );
}
