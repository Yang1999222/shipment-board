import { useId, useMemo, useState } from "react";
import { searchOrderPick, trimAmount, type OrderPickEntry } from "../lib/orderPick.ts";

/**
 * 汇率换算页「关联订单」（v2.3.0，设计稿「汇率换算 · 已选订单」）：
 * 没选时是搜索框 + 下拉；选中后显示「商品 · 单号 · 平台」小标签和 ×，右侧是汇率状态。
 */
export function FxOrderPicker({
  index,
  linked,
  onPick,
}: {
  index: OrderPickEntry[];
  linked: OrderPickEntry | null;
  onPick: (entry: OrderPickEntry | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const hits = useMemo(() => (open ? searchOrderPick(index, query, 8) : []), [open, index, query]);

  function choose(e: OrderPickEntry) {
    onPick(e);
    setQuery("");
    setOpen(false);
  }

  if (linked) {
    const o = linked.order;
    const locked = o.fxRate ? `已锁定 · 1 ${linked.currency} = ${trimAmount(o.fxRate)} CNY` : "未锁定";
    return (
      <div className="fx-link">
        <div className="fx-link-head">
          <span className="fx-cell-label">关联订单</span>
          <button type="button" className="fx-link-manual" onClick={() => onPick(null)}>
            不关联，手动输入
          </button>
        </div>
        <div className="fx-link-box">
          <span className="fx-link-chip">
            {linked.title}
            {o.orderNo ? (
              <>
                {" · "}
                <span className="mono-track">{o.orderNo}</span>
              </>
            ) : null}
            {o.platform ? ` · ${o.platform}` : ""}
            <button type="button" aria-label="清除关联订单" onClick={() => onPick(null)}>
              ×
            </button>
          </span>
          <span className="fx-link-state" data-locked={o.fxRate ? "1" : undefined}>
            {locked}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="fx-link">
      <div className="fx-link-head">
        <label className="fx-cell-label" htmlFor={`${listId}-q`}>
          关联订单（可选）
        </label>
        <span className="fx-link-hint">选中后自动带入金额和币种，可把汇率写进这单的账单</span>
      </div>
      <div className="fx-link-search">
        <input
          id={`${listId}-q`}
          type="search"
          role="combobox"
          aria-expanded={open && hits.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder={index.length ? "搜索商品名、单号、平台或运单号" : "没有可折算的外币订单"}
          disabled={!index.length}
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter" && hits[active]) {
              e.preventDefault();
              choose(hits[active]!);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
        />
        {open && hits.length ? (
          <ul id={listId} role="listbox" className="fx-link-list">
            {hits.map((h, i) => (
              <li
                key={h.order.id}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(h);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="fx-link-title">{h.title}</span>
                <small>
                  {[h.order.platform, h.order.orderNo].filter(Boolean).join(" · ")}
                  {" · "}
                  <span className="tabular-nums">
                    {h.currency} {trimAmount(h.order.amount)}
                  </span>
                  {h.order.fxRate ? " · 已锁定汇率" : ""}
                </small>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
