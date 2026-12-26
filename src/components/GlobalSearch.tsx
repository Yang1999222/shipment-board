import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { usePinyinVersion } from "../lib/pinyinMatch.ts";
import type { Shipment } from "../types.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import type { ApiTask } from "../lib/tasksApi.ts";
import type { ApiReviewItem } from "../lib/reviewApi.ts";
import { calendarIndexFor } from "../lib/calendarItems.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import { useNow } from "../lib/useNow.ts";
import { StatusLight } from "./StatusLight.tsx";
import { useQuery } from "@tanstack/react-query";
import { fetchMainThumbs, imageUrl, MAIN_THUMBS_KEY } from "../lib/imagesApi.ts";
import {
  EMPTY_RESULT,
  RANK_TYPO,
  SEARCH_OPEN_EVENT,
  flatHits,
  globalSearch,
  markParts,
  shortDay,
  type SearchHit,
  type SearchOpenDetail,
  type SearchResult,
} from "../lib/globalSearch.ts";

export type GlobalSearchProps = {
  shipments: Shipment[];
  tasks: ApiTask[];
  reviewItems: ApiReviewItem[];
  orders: ApiOrder[];
  /** 打开运单详情；result 给「来自搜索」返回条用 */
  onOpenShipment: (pageId: string, result: SearchResult) => void;
  /** Shift+Enter / 没选中时 Enter：在清单里按关键词筛 */
  onLocate: (query: string) => void;
  onOpenDay: (day: string) => void;
};

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function Marked({ text, q }: { text: string; q: string }) {
  return (
    <>
      {markParts(text, q).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

/**
 * v2.25.0 顶栏全局搜索（Stitch「全局搜索 · 定位运单」）。
 * 边打字边出结果（运单 / 订单 / 日历事项）；↑↓ 选择，Enter 打开，Shift+Enter 在清单中定位，Esc 关闭；
 * Ctrl K（Mac 上 ⌘K）在任何页面跳到这里。
 */
export function GlobalSearch({ shipments, tasks, reviewItems, orders, onOpenShipment, onLocate, onOpenDay }: GlobalSearchProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const deferred = useDeferredValue(query);
  const deferredRef = useRef(deferred);
  useEffect(() => {
    deferredRef.current = deferred;
  });
  const calendar = useMemo(
    () => (deferred.trim() ? calendarIndexFor({ shipments, tasks, reviewItems, orders }) : null),
    [deferred, shipments, tasks, reviewItems, orders],
  );
  // v2.30.0 拼音字典加载好后重新算一次
  const pinyinVersion = usePinyinVersion(deferred);
  const result = useMemo(
    () => (deferred.trim() ? globalSearch(deferred, shipments, calendar) : EMPTY_RESULT),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deferred, shipments, calendar, pinyinVersion],
  );
  const hits = useMemo(() => flatHits(result), [result]);
  // v2.63.1 运单结果显示商品主图（和主界面卡片同一个接口、同一份缓存）
  const thumbOrderIds = useMemo(() => {
    const ids = new Set<string>();
    for (const h of result.shipments) if (h.shipment.serverOrderId) ids.add(h.shipment.serverOrderId);
    return [...ids].sort();
  }, [result]);
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, thumbOrderIds.join(",")],
    queryFn: () => fetchMainThumbs(thumbOrderIds),
    enabled: thumbOrderIds.length > 0,
    staleTime: 60_000,
  });
  const thumbOf = (s: Shipment) => (s.serverOrderId ? thumbs.data?.[s.serverOrderId] : undefined);
  const pendingKey = useRef<string | null>(null);
  const hitsRef = useRef(hits);
  const queryRef = useRef(query);
  useEffect(() => {
    hitsRef.current = hits;
    queryRef.current = query;
  });

  // 结果变了：回到第一条；从返回条回来时选中刚才那一条
  useEffect(() => {
    const want = pendingKey.current;
    const i = want ? hits.findIndex((h) => h.key === want) : -1;
    if (want && i >= 0) pendingKey.current = null;
    setActive(i >= 0 ? i : 0);
  }, [hits]);

  // Ctrl K / ⌘K
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 运单详情「返回搜索结果」
  useEffect(() => {
    const onReopen = (e: Event) => {
      const d = (e as CustomEvent<SearchOpenDetail>).detail;
      if (!d) return;
      // 关键词没变：结果不会重算，直接选中刚才那一条；变了就等结果出来再选
      const same = d.query === queryRef.current && d.query === deferredRef.current;
      const i = same && d.activeKey ? hitsRef.current.findIndex((h) => h.key === d.activeKey) : -1;
      if (i >= 0) setActive(i);
      else pendingKey.current = d.activeKey || null;
      setQuery(d.query);
      setOpen(true);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    };
    window.addEventListener(SEARCH_OPEN_EVENT, onReopen);
    return () => window.removeEventListener(SEARCH_OPEN_EVENT, onReopen);
  }, []);

  // 点外面关掉
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const choose = (h: SearchHit) => {
    setOpen(false);
    inputRef.current?.blur();
    if (h.kind === "shipment") onOpenShipment(h.pageId, result);
    else if (h.kind === "order") onLocate(h.orderNo);
    else if (h.item.pageId) onOpenShipment(h.item.pageId, result);
    else onOpenDay(h.day);
  };

  const locate = () => {
    const q = query.trim();
    if (!q) return;
    setOpen(false);
    inputRef.current?.blur();
    onLocate(q);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!hits.length) return;
      e.preventDefault();
      setOpen(true);
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % hits.length : (i - 1 + hits.length) % hits.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey || !open || !hits.length) locate();
      else choose(hits[active] ?? hits[0]!);
    } else if (e.key === "Escape") {
      if (open && query) {
        e.preventDefault();
        setOpen(false);
      } else inputRef.current?.blur();
    }
  };

  const nowMs = useNow();
  const q = result.query;
  const showPanel = open && Boolean(query.trim());
  const optId = (i: number) => `${listId}-o${i}`;
  let idx = -1;
  const row = (h: SearchHit, body: ReactNode, action: string) => {
    idx++;
    const i = idx;
    return (
      <li
        key={h.key}
        id={optId(i)}
        role="option"
        aria-selected={i === active}
        className="gs-row"
        onMouseEnter={() => setActive(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => choose(h)}
      >
        {body}
        <span className="gs-act" aria-hidden="true">
          {action}
          {i === active ? " ↵" : ""}
        </span>
      </li>
    );
  };

  return (
    <div className="gs" ref={wrapRef}>
      <form
        className="board-topbar-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <span className="board-topbar-search-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="9" r="5" />
            <path d="M13 13l3.5 3.5" />
          </svg>
        </span>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="搜索商品名、单号、承运商…"
          aria-label="搜索商品名、单号、承运商"
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showPanel && hits.length ? optId(active) : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <kbd className="gs-kbd" aria-hidden="true">
          {isMac ? "⌘ K" : "Ctrl K"}
        </kbd>
      </form>
      {showPanel ? (
        <div className="gs-panel">
          <ul id={listId} role="listbox" aria-label="搜索结果" className="gs-list">
            {result.shipments.length ? (
              <li role="presentation" className="gs-group">
                <span>运单</span>
                <span>{result.shipmentTotal} 条匹配</span>
              </li>
            ) : null}
            {result.shipments.map((h) => {
              const light = shipmentLight(h.shipment, nowMs);
              return row(
                h,
                <>
                  <StatusLight light={light} />
                  <span className="gs-thumb" aria-hidden="true">
                    {thumbOf(h.shipment) ? (
                      <img src={imageUrl(thumbOf(h.shipment)!, "thumb")} alt="" loading="lazy" />
                    ) : (
                      [...(h.shipment.name || "?")][0]
                    )}
                  </span>
                  <span className="gs-main">
                    <span className="gs-title">
                      <strong>
                        <Marked text={h.shipment.name || h.shipment.item || "未命名"} q={q} />
                      </strong>
                      <span className="gs-chip" data-tone={light.staleHours != null ? "stale" : undefined}>
                        {light.text}
                      </span>
                      {h.rank === RANK_TYPO ? (
                        <span className="gs-chip gs-typo" title="没有完全对上，可能是打错了字或单号差一两位">
                          相近
                        </span>
                      ) : null}
                    </span>
                    <span className="gs-sub">
                      {h.shipment.trackingNo ? (
                        <code>
                          <Marked text={h.shipment.trackingNo} q={q} />
                        </code>
                      ) : (
                        <span>没有单号</span>
                      )}
                      {(h.shipment.carrierName ?? h.shipment.carrier) ? <span>{h.shipment.carrierName ?? h.shipment.carrier}</span> : null}
                      {h.shipment.latest ? (
                        <span className="gs-latest">
                          <Marked text={h.shipment.latest} q={q} />
                        </span>
                      ) : null}
                      {h.shipment.eventAt ? <span>{formatRelativeZh(h.shipment.eventAt, nowMs)}</span> : null}
                    </span>
                  </span>
                </>,
                "打开运单",
              );
            })}
            {result.orders.length ? (
              <li role="presentation" className="gs-group">
                <span>订单 / 清单</span>
              </li>
            ) : null}
            {result.orders.map((h) =>
              row(
                h,
                <span className="gs-main">
                  <span className="gs-sub gs-one">
                    <code>
                      <Marked text={h.orderNo} q={q} />
                    </code>
                    <strong>
                      <Marked text={h.title} q={q} />
                    </strong>
                    {h.platform ? <span>{h.platform}</span> : null}
                    {h.packages > 1 ? <span>{h.packages} 个包裹</span> : null}
                    {h.typo ? (
                      <span className="gs-chip gs-typo" title="没有完全对上，可能是打错了字或单号差一两位">
                        相近
                      </span>
                    ) : null}
                  </span>
                </span>,
                "清单中查看",
              ),
            )}
            {result.calendar.length ? (
              <li role="presentation" className="gs-group">
                <span>日历事项</span>
              </li>
            ) : null}
            {result.calendar.map((h) =>
              row(
                h,
                <span className="gs-main">
                  <span className="gs-sub gs-one">
                    <span className="gs-day">{shortDay(h.day)}</span>
                    <span className="gs-chip" data-soft="true">
                      {h.item.tag}
                    </span>
                    <strong>
                      <Marked text={h.item.refName || h.item.title} q={q} />
                    </strong>
                    {h.item.refName && h.item.title !== h.item.refName ? (
                      <span className="gs-latest">
                        <Marked text={h.item.title} q={q} />
                      </span>
                    ) : null}
                  </span>
                </span>,
                h.item.pageId ? "打开运单" : "日历中查看",
              ),
            )}
            {!hits.length ? (
              <li role="presentation" className="gs-empty">
                {deferred !== query ? "正在找…" : `没有找到「${query.trim()}」。按 Enter 在清单里搜全部字段。`}
              </li>
            ) : null}
          </ul>
          <div className="gs-foot" aria-hidden="true">
            ↑↓ 选择 · Enter 打开 · Shift+Enter 在清单中定位 · Esc 关闭
          </div>
        </div>
      ) : null}
    </div>
  );
}
