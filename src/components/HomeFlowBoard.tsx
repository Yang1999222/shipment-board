import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { arrivalLabel } from "../lib/arrivalKind.ts";
import { copyText } from "../lib/aboutApi.ts";
import type { BoardViewId } from "../lib/boardNav.ts";
import {
  etaShort,
  expandAll,
  isColumnCollapsed,
  lastTrackLine,
  lastTrackParts,
  readColumnPrefs,
  staleShipments,
  weekArrivals,
  writeColumnPrefs,
  type ColumnPrefs,
} from "../lib/homeFocus.ts";
import {
  groupShipmentsByHomeColumn,
  HOME_COLUMNS,
  isStaleShipment,
  trackingTail,
  type HomeColumnId,
} from "../lib/homePipeline.ts";
import { fetchMainThumbs, imageUrl, MAIN_THUMBS_KEY, thumbOf } from "../lib/imagesApi.ts";
import type { ApiReviewItem } from "../lib/reviewApi.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import type { ApiTask } from "../lib/tasksApi.ts";
import type { Shipment } from "../types.ts";
import { staleText } from "../../shared/domain/packageLight.ts";
import { ReceivedButton, type Receive } from "./ReceivedButton.tsx";
import { StatusLight } from "./StatusLight.tsx";
import { TagChips, TagDot } from "./TagChips.tsx";
import { groupByTopCategory, type CategoryGroup, type CategoryLike } from "../domain/categories.ts";
import { useNow } from "../lib/useNow.ts";

/** Cards shown per column at first, and how many more each 「再显示」 adds. */
const HOME_COL_FIRST = 10;
const HOME_COL_MORE = 20;
/** 摘要展开后列出的条数 */
const SUMMARY_LIST = 5;

type SummaryId = "stale" | "review" | "tasks" | "week";
/** 停更没有图标：红色和字就够了，灯只放在包裹旁边 */
const SUMMARY_ICON: Record<SummaryId, string> = { stale: "", review: "☑", tasks: "✓", week: "▦" };

const STALE_ONLY_KEY = "wuliu-home-stale-only-v1";
/** v2.49.0 「按分类分组」记在本机（localStorage，关掉浏览器也记得） */
const GROUP_CAT_KEY = "wuliu-home-group-cat-v1";

function readGroupCat(): boolean {
  try {
    return window.localStorage.getItem(GROUP_CAT_KEY) === "1";
  } catch {
    return false;
  }
}

function nameOf(s: Shipment) {
  return s.name || s.item || "未命名";
}

function readStaleOnly(): boolean {
  try {
    return window.sessionStorage.getItem(STALE_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 主界面（v2.39.0 按 Stitch「主界面 · 聚焦跟进」）：一条可展开的摘要
 * （轨迹停更 / 待核实 / 待办 / 本周预计到达，一次只展开一种），下面是五列在途看板：
 * 列可收起成竖条（空列默认收起，记在本机），「只看停更」「全部展开」，
 * 点卡片在右侧抽屉快速跟进。
 */
export function HomeFlowBoard({
  shipments,
  counts,
  apiOnline = true,
  tasks = [],
  reviewItems = [],
  onOpenView,
  onOpenTrackStale,
  onOpenShipment,
  onOpenMap,
  categories = [],
  receive,
}: {
  shipments: Shipment[];
  /** 卡片、快速抽屉上的「已签收」 */
  receive?: Receive;
  /** v2.49.0 货物分类（排好序），给「按分类分组」用；没有分类时不出这个按钮 */
  categories?: readonly CategoryLike[];
  counts: Partial<Record<BoardViewId, number>>;
  apiOnline?: boolean;
  tasks?: ApiTask[];
  reviewItems?: ApiReviewItem[];
  onOpenView: (id: BoardViewId) => void;
  /** Open 物流动态检测 with 「轨迹停更」 filter. */
  onOpenTrackStale: () => void;
  onOpenShipment: (pageId: string) => void;
  /** 运输地图；给了包裹 id 就直接定位那一票 */
  onOpenMap?: (packageId?: string) => void;
}) {
  const nowMs = useNow();
  const stale = useMemo(() => staleShipments(shipments, nowMs), [shipments, nowMs]);
  const week = useMemo(() => weekArrivals(shipments, nowMs), [shipments, nowMs]);
  const [staleOnly, setStaleOnly] = useState(readStaleOnly);
  const shown = useMemo(
    () => (staleOnly ? shipments.filter((s) => isStaleShipment(s, nowMs)) : shipments),
    [shipments, staleOnly, nowMs],
  );
  const columns = useMemo(() => groupShipmentsByHomeColumn(shown, nowMs), [shown, nowMs]);
  const total = HOME_COLUMNS.reduce((n, c) => n + columns[c.id].length, 0);
  const [open, setOpen] = useState<SummaryId | null>(null);
  const [prefs, setPrefs] = useState<ColumnPrefs>(() => readColumnPrefs());
  const [drawer, setDrawer] = useState<Shipment | null>(null);
  const [lastOpened, setLastOpened] = useState<string | null>(null);
  const [groupCat, setGroupCat] = useState(readGroupCat);
  const canGroup = categories.length > 0;
  const grouped = groupCat && canGroup;

  function toggleGroupCat() {
    const next = !groupCat;
    setGroupCat(next);
    try {
      window.localStorage.setItem(GROUP_CAT_KEY, next ? "1" : "0");
    } catch {
      /* not remembered */
    }
  }

  // 商品主图（和我的转运同一个接口）：只取看板上的订单。
  const orderIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of shown) if (s.serverOrderId) ids.add(s.serverOrderId);
    return [...ids].sort().slice(0, 200);
  }, [shown]);
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, orderIds.join(",")],
    queryFn: () => fetchMainThumbs(orderIds),
    enabled: apiOnline && orderIds.length > 0,
    staleTime: 60_000,
  });
  const thumbIn = (s: Shipment) => thumbOf(s, thumbs.data);

  function toggleStaleOnly() {
    const next = !staleOnly;
    setStaleOnly(next);
    try {
      window.sessionStorage.setItem(STALE_ONLY_KEY, next ? "1" : "0");
    } catch {
      /* not remembered */
    }
  }

  function setCollapsed(id: HomeColumnId, collapsed: boolean) {
    const next = { ...prefs, [id]: collapsed };
    setPrefs(next);
    writeColumnPrefs(next);
  }

  function showAll() {
    const next = expandAll();
    setPrefs(next);
    writeColumnPrefs(next);
    if (staleOnly) toggleStaleOnly();
  }

  function openCard(s: Shipment) {
    setLastOpened(s.pageId || s.id);
    setDrawer(s);
  }

  const summary: { id: SummaryId; label: string; tone?: string }[] = [
    { id: "stale", label: `轨迹停更 ${stale.length} 票`, tone: stale.length ? "stale" : undefined },
    { id: "review", label: `待核实 ${counts.review ?? reviewItems.length} 条`, tone: "review" },
    { id: "tasks", label: `待办 ${counts.tasks ?? tasks.length} 项`, tone: "tasks" },
    { id: "week", label: `本周预计到达 ${week.length} 票`, tone: "week" },
  ];

  return (
    <section className="section home-stitch home-focus" aria-labelledby="home-stitch-heading">
      <h2 id="home-stitch-heading" className="visually-hidden">
        主界面看板
      </h2>

      <div className="home-focus-summary" role="group" aria-label="需要跟进">
        {summary.map((it) => (
          <button
            key={it.id}
            type="button"
            className="home-focus-pill"
            data-tone={it.tone}
            data-kind={it.id}
            aria-expanded={open === it.id}
            aria-controls="home-focus-panel"
            onClick={() => setOpen((cur) => (cur === it.id ? null : it.id))}
          >
            {SUMMARY_ICON[it.id] ? (
              <span className="home-focus-pill-icon" aria-hidden="true">
                {SUMMARY_ICON[it.id]}
              </span>
            ) : null}
            <span className="home-focus-pill-label">{it.label}</span>
            <span className="home-focus-pill-chevron" aria-hidden="true">
              ⌄
            </span>
          </button>
        ))}
      </div>

      {open ? (
        <div id="home-focus-panel" className="home-focus-panel" data-kind={open} role="region" aria-label={summary.find((s) => s.id === open)?.label}>
          <SummaryPanel
            id={open}
            stale={stale}
            week={week}
            tasks={tasks}
            reviewItems={reviewItems}
            nowMs={nowMs}
            onDrawer={openCard}
            onOpenShipment={onOpenShipment}
            onOpenView={onOpenView}
            onOpenTrackStale={onOpenTrackStale}
          />
          <button type="button" className="home-focus-panel-close" aria-label="收起" onClick={() => setOpen(null)}>
            ×
          </button>
        </div>
      ) : null}

      <div className="home-focus-board-head">
        <h3>在途流转看板</h3>
        <span className="home-focus-board-sub">
          {staleOnly ? `只看停更 · ${total} 票` : `共 ${total} 票`} · 点击卡片在右侧抽屉快速跟进
        </span>
        <span className="home-focus-board-tools">
          <button
            type="button"
            className="home-focus-tool"
            data-tone="stale"
            aria-pressed={staleOnly}
            onClick={toggleStaleOnly}
          >
            只看停更
          </button>
          {canGroup ? (
            <button
              type="button"
              className="home-focus-tool"
              aria-pressed={grouped}
              title="每一列里按货物分类（一级）分段，顺序跟设置里的分类顺序"
              onClick={toggleGroupCat}
            >
              ▤ 按分类分组
            </button>
          ) : null}
          <button type="button" className="home-focus-tool" onClick={showAll}>
            全部展开
          </button>
          {onOpenMap ? (
            <button type="button" className="home-focus-tool" onClick={() => onOpenMap()}>
              ◍ 运输地图
            </button>
          ) : null}
        </span>
      </div>

      <div className="home-kanban home-focus-kanban" role="region" aria-label="按运输阶段分列">
        {HOME_COLUMNS.map((col) => {
          const items = columns[col.id];
          const collapsed = isColumnCollapsed(col.id, items.length, prefs);
          return (
            <HomeColumn
              key={col.id}
              id={col.id}
              title={col.title}
              items={items}
              groups={grouped ? groupByTopCategory(items, categories) : null}
              collapsed={collapsed}
              nowMs={nowMs}
              activeId={lastOpened}
              thumbOf={thumbIn}
              onToggle={() => setCollapsed(col.id, !collapsed)}
              onOpen={openCard}
              receive={receive}
            />
          );
        })}
      </div>
      {staleOnly && total === 0 ? <p className="home-focus-empty">现在没有停更的运单。</p> : null}

      {drawer ? (
        <HomeQuickDrawer
          shipment={drawer}
          nowMs={nowMs}
          thumbId={thumbIn(drawer)}
          onClose={() => setDrawer(null)}
          receive={receive}
          onOpenShipment={(id) => {
            setDrawer(null);
            onOpenShipment(id);
          }}
          onOpenMap={
            onOpenMap && drawer.serverPackageId
              ? () => {
                  const id = drawer.serverPackageId!;
                  setDrawer(null);
                  onOpenMap(id);
                }
              : undefined
          }
        />
      ) : null}
    </section>
  );
}

function SummaryPanel({
  id,
  stale,
  week,
  tasks,
  reviewItems,
  nowMs,
  onDrawer,
  onOpenShipment,
  onOpenView,
  onOpenTrackStale,
}: {
  id: SummaryId;
  stale: Shipment[];
  week: Shipment[];
  tasks: ApiTask[];
  reviewItems: ApiReviewItem[];
  nowMs: number;
  onDrawer: (s: Shipment) => void;
  onOpenShipment: (pageId: string) => void;
  onOpenView: (id: BoardViewId) => void;
  onOpenTrackStale: () => void;
}) {
  if (id === "stale") {
    if (!stale.length) return <p className="home-focus-panel-empty">没有停更的运单，物流都在动。</p>;
    return (
      <>
        <ul className="home-focus-stale">
          {stale.slice(0, SUMMARY_LIST).map((s) => {
            const pageId = s.pageId || s.id;
            const light = shipmentLight(s, nowMs);
            return (
              <li key={pageId}>
                <span className="home-focus-stale-name">
                  <StatusLight light={light} />
                  <b>{nameOf(s)}</b>
                  <code>{s.trackingNo || "—"}</code>
                </span>
                <span className="home-kanban-stale-badge">{light.text}</span>
                <span className="home-focus-stale-event" title={s.latest}>
                  {s.latest || "暂无最近事件"}
                </span>
                <span className="home-focus-stale-actions">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => onDrawer(s)}>
                    在抽屉查看
                  </button>
                  <button type="button" className="btn-primary btn-sm" onClick={() => onOpenShipment(pageId)}>
                    优先跟进 →
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
        <button type="button" className="home-focus-panel-link" onClick={onOpenTrackStale}>
          在物流动态检测里看全部 {stale.length} 票 ›
        </button>
      </>
    );
  }
  if (id === "review") {
    return (
      <>
        {reviewItems.length ? (
          <ul className="home-focus-list">
            {reviewItems.slice(0, SUMMARY_LIST).map((r) => (
              <li key={r.id}>{r.sourceMail?.subject?.trim() || r.reason || "待核实"}</li>
            ))}
          </ul>
        ) : (
          <p className="home-focus-panel-empty">没有待核实的内容。</p>
        )}
        <button type="button" className="home-focus-panel-link" onClick={() => onOpenView("review")}>
          打开核实队列 ›
        </button>
      </>
    );
  }
  if (id === "tasks") {
    return (
      <>
        {tasks.length ? (
          <ul className="home-focus-list">
            {tasks.slice(0, SUMMARY_LIST).map((t) => (
              <li key={t.id}>{t.title}</li>
            ))}
          </ul>
        ) : (
          <p className="home-focus-panel-empty">今天没有待办。</p>
        )}
        <button type="button" className="home-focus-panel-link" onClick={() => onOpenView("tasks")}>
          查看全部待办 ›
        </button>
      </>
    );
  }
  return (
    <>
      {week.length ? (
        <ul className="home-focus-list">
          {week.slice(0, SUMMARY_LIST * 2).map((s) => {
            const pageId = s.pageId || s.id;
            return (
              <li key={pageId}>
                <button type="button" className="home-focus-list-link" onClick={() => onDrawer(s)}>
                  {nameOf(s)}（{trackingTail(s.trackingNo)}）
                </button>
                <span className="home-focus-list-meta">预计 {etaShort(s.eta)}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="home-focus-panel-empty">本周没有预计到达的运单。</p>
      )}
      <button type="button" className="home-focus-panel-link" onClick={() => onOpenView("calendar")}>
        在日历中查看 ›
      </button>
    </>
  );
}

type GroupRow = { kind: "head"; group: CategoryGroup<Shipment> } | { kind: "card"; item: Shipment };

/** 分组后的行：段头 + 卡片，最多 limit 张卡片（段头不算）。 */
function groupRows(groups: CategoryGroup<Shipment>[], limit: number): GroupRow[] {
  const rows: GroupRow[] = [];
  let left = limit;
  for (const g of groups) {
    if (left <= 0) break;
    rows.push({ kind: "head", group: g });
    for (const it of g.items.slice(0, left)) rows.push({ kind: "card", item: it });
    left -= Math.min(left, g.items.length);
  }
  return rows;
}

function HomeColumn({
  id,
  title,
  items,
  groups,
  collapsed,
  nowMs,
  activeId,
  thumbOf,
  onToggle,
  onOpen,
  receive,
}: {
  id: HomeColumnId;
  title: string;
  items: Shipment[];
  /** v2.49.0 按一级分类分好的段；null = 不分组 */
  groups: CategoryGroup<Shipment>[] | null;
  collapsed: boolean;
  nowMs: number;
  activeId: string | null;
  thumbOf: (s: Shipment) => string | undefined;
  onToggle: () => void;
  onOpen: (s: Shipment) => void;
  receive?: Receive;
}) {
  const [limit, setLimit] = useState(HOME_COL_FIRST);
  const staleHere = items.filter((s) => isStaleShipment(s, nowMs)).length;

  function renderCard(s: Shipment) {
    const pageId = s.pageId || s.id;
    const light = shipmentLight(s, nowMs);
    const thumb = thumbOf(s);
    const eta = arrivalLabel(s, nowMs);
    return (
      <li key={pageId}>
        <button
          type="button"
          className="home-kanban-card"
          data-stale={light.staleHours != null ? "true" : undefined}
          data-active={activeId === pageId ? "true" : undefined}
          data-page-id={pageId}
          onClick={() => onOpen(s)}
        >
          <span className="home-kanban-card-top">
            <span className="home-kanban-thumb" aria-hidden="true">
              {thumb ? <img src={imageUrl(thumb, "thumb")} alt="" loading="lazy" /> : "▣"}
            </span>
            <StatusLight light={light} speak />
            <span className="home-kanban-card-title" title={nameOf(s)}>
              {nameOf(s)}
            </span>
            <span className="home-kanban-tail mono-track" title={s.trackingNo || ""}>
              {trackingTail(s.trackingNo)}
            </span>
          </span>
          <span className="home-kanban-card-event" title={s.latest}>
            {s.latest || "暂无最近事件"}
          </span>
          <TagChips tags={s.tags} max={2} category={s.category} />
          {light.staleHours != null || light.label !== title ? (
            // 灯已经把这几个字念过了
            <span className="home-kanban-stale-badge" aria-hidden="true" data-tone={light.staleHours != null ? undefined : "phase"}>
              {/* 列名已经写了阶段；待取件和派送在同一列，要写出来 */}
              {light.label !== title ? light.text : staleText(light.staleHours!)}
            </span>
          ) : null}
          <span className="home-kanban-card-foot">
            <TrackClock eventAt={s.eventAt} nowMs={nowMs} />
            {eta ? <span className="home-kanban-eta tabular-nums" data-overdue={eta.overdue || undefined}>{eta.text}</span> : null}
          </span>
        </button>
        <ReceivedButton shipment={s} receive={receive} className="home-kanban-received" />
      </li>
    );
  }

  if (collapsed) {
    return (
      <section className="home-kanban-col" data-col={id} data-collapsed="true" aria-label={`${title}（已收起）`}>
        <button
          type="button"
          className="home-kanban-strip"
          aria-expanded={false}
          title={`展开「${title}」`}
          onClick={onToggle}
        >
          <span className="home-kanban-strip-count tabular-nums">{items.length}</span>
          <span className="home-kanban-strip-name">{title}</span>
          {staleHere ? <span className="home-kanban-strip-stale">停更 {staleHere}</span> : null}
        </button>
      </section>
    );
  }

  const shown = items.length > limit ? items.slice(0, limit) : items;
  const rest = items.length - shown.length;
  return (
    <section className="home-kanban-col" data-col={id} aria-labelledby={`home-col-${id}`}>
      <header className="home-kanban-col-head">
        <h3 id={`home-col-${id}`}>{title}</h3>
        <span className="home-kanban-col-count tabular-nums" data-tone={staleHere ? "stale" : undefined}>
          {items.length}
        </span>
        <button
          type="button"
          className="home-kanban-collapse"
          aria-expanded={true}
          aria-label={`收起「${title}」`}
          title="收起这一列"
          onClick={onToggle}
        >
          ‹
        </button>
      </header>
      {items.length === 0 ? (
        <p className="home-kanban-empty">暂无</p>
      ) : (
        <ul className="home-kanban-list" data-grouped={groups ? "true" : undefined}>
          {groups
            ? groupRows(groups, limit).map((r) =>
                r.kind === "head" ? (
                  <li key={`g-${r.group.id}`} className="home-kanban-group" data-none={r.group.items.length && r.group.id === "__none" ? "true" : undefined}>
                    <TagDot color={r.group.color} />
                    <span className="home-kanban-group-name">{r.group.name}</span>
                    <span className="home-kanban-group-n tabular-nums">{r.group.items.length}</span>
                  </li>
                ) : (
                  renderCard(r.item)
                ),
              )
            : shown.map(renderCard)}
        </ul>
      )}
      {rest > 0 ? (
        <button type="button" className="home-kanban-more" onClick={() => setLimit((n) => n + HOME_COL_MORE)}>
          还有 {rest} 票 · 再显示 {Math.min(rest, HOME_COL_MORE)} 票
        </button>
      ) : null}
    </section>
  );
}

/** 卡片底部「最后轨迹 MM-DD HH:mm · N 小时前」：两段各自不断行，窄列里整段换行。 */
function TrackClock({ eventAt, nowMs }: { eventAt: string; nowMs: number }) {
  const [abs, rel] = lastTrackParts(eventAt, nowMs);
  return (
    <span className="home-kanban-card-clock tabular-nums">
      <span>{abs}</span>
      {rel ? (
        <>
          {" "}
          <span>· {rel}</span>
        </>
      ) : null}
    </span>
  );
}

/** 右侧快速抽屉：最新事件、预计送达、单号，按钮去完整详情 / 地图。Esc 关闭，焦点回到卡片。 */
function HomeQuickDrawer({
  shipment: s,
  nowMs,
  thumbId,
  onClose,
  onOpenShipment,
  onOpenMap,
  receive,
}: {
  shipment: Shipment;
  nowMs: number;
  receive?: Receive;
  thumbId?: string;
  onClose: () => void;
  onOpenShipment: (pageId: string) => void;
  onOpenMap?: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  // 父组件每次渲染都给新的 onClose；放进 ref，免得 effect 重跑把焦点抢回 ×。
  const closeFn = useRef(onClose);
  useEffect(() => {
    closeFn.current = onClose;
  });
  const [copied, setCopied] = useState("");
  const pageId = s.pageId || s.id;
  const light = shipmentLight(s, nowMs);
  const isStale = light.staleHours != null;
  const eta = arrivalLabel(s, nowMs);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFn.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // 回到触发的卡片（卡片可能因筛选重新渲染，按 id 找）
      const card = document.querySelector<HTMLElement>(`.home-kanban-card[data-page-id="${CSS.escape(pageId)}"]`);
      (card || prev)?.focus?.();
    };
  }, [pageId]);

  async function copyNo() {
    if (!s.trackingNo) return;
    setCopied((await copyText(s.trackingNo)) ? "已复制单号" : "复制失败，请手动选中");
  }

  return (
    <div className="od-layer home-qd-layer" role="presentation">
      <button type="button" className="od-backdrop" aria-label="关闭快速跟进" tabIndex={-1} onClick={onClose} />
      <aside className="od-drawer home-qd" role="dialog" aria-modal="true" aria-labelledby="home-qd-title">
        <header className="home-qd-head">
          <span className="home-kanban-thumb home-qd-thumb" aria-hidden="true">
            {thumbId ? <img src={imageUrl(thumbId, "thumb")} alt="" /> : "▣"}
          </span>
          <div className="home-qd-title-wrap">
            <div className="home-qd-title-line">
              <StatusLight light={light} />
              <h2 id="home-qd-title">{nameOf(s)}</h2>
            </div>
            <p>
              {s.platform || "—"}
              {s.orderId ? ` · ${s.orderId}` : ""}
            </p>
          </div>
          <button ref={closeRef} type="button" className="od-close" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="home-qd-body">
          <div className="home-qd-status">
            <span className="home-qd-chip" data-tone={isStale ? "stale" : undefined}>
              {light.text}
            </span>
            {["部分签收", "待核实"].includes(s.status) ? <span className="home-qd-chip">订单{s.status}</span> : null}
            <TagChips tags={s.tags} max={4} category={s.category} />
          </div>

          <section className="home-qd-block" data-tone={isStale ? "stale" : undefined}>
            <h3>最新事件</h3>
            <p className="home-qd-event">{s.latest || "暂无最近事件"}</p>
            <p className="home-qd-sub tabular-nums">{lastTrackLine(s.eventAt, nowMs)}</p>
            {isStale ? <p className="home-qd-hint">轨迹已停更，建议联系承运商或转运商核查。</p> : null}
          </section>

          <dl className="home-qd-facts">
            <dt>{eta?.name ?? "预计送达"}</dt>
            <dd className="tabular-nums">{eta ? (eta.overdue ? eta.text : eta.day) : "暂无"}</dd>
            <dt>承运商</dt>
            <dd>{(s.carrierName ?? s.carrier) || "—"}</dd>
            <dt>单号</dt>
            <dd>
              {s.trackingNo ? (
                <>
                  <code>{s.trackingNo}</code>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void copyNo()}>
                    复制
                  </button>
                </>
              ) : (
                "还没有单号"
              )}
            </dd>
          </dl>
          {copied ? (
            <p className="home-qd-sub" role="status">
              {copied}
            </p>
          ) : null}
        </div>

        <footer className="home-qd-foot">
          {onOpenMap ? (
            <button type="button" className="btn-secondary" onClick={onOpenMap}>
              在地图上看
            </button>
          ) : null}
          <ReceivedButton
            shipment={s}
            receive={
              receive?.onReceived && {
                ...receive,
                onReceived: (x) => {
                  // 标完这张卡就不在看板上了，抽屉一起收起来，好看见下面的「撤销」
                  onClose();
                  return receive.onReceived?.(x);
                },
              }
            }
          />
          <button type="button" className="btn-primary" onClick={() => onOpenShipment(pageId)}>
            打开完整详情 →
          </button>
        </footer>
      </aside>
    </div>
  );
}
