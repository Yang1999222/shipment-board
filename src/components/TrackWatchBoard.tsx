import { carrierMismatch, isMismatchDismissed } from "../lib/carrierCheck.ts";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pollActiveTracks } from "../lib/dailySync.ts";
import { fetchMainThumbs, imageUrl, MAIN_THUMBS_KEY } from "../lib/imagesApi.ts";
import { fetchSyncStatus } from "../lib/syncStatusApi.ts";
import { isShipmentDone } from "../lib/shipmentDone.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import {
  homeColumnForShipment,
  HOME_COLUMNS,
} from "../lib/homePipeline.ts";
import { routeLine } from "../lib/routeLine.ts";
import { formatSyncClock, packageStageLabel } from "../lib/syncHealth.ts";
import {
  trackWatchReportFor,
  summarizeTrackWatch,
  trackWatchKindLabel,
  type TrackWatchKind,
  type TrackWatchReport,
} from "../lib/trackWatchBoard.ts";
import { boardKeys } from "../queries/boardData.ts";
import type { Shipment } from "../types.ts";
import { OrderImageQuick, type ImageTarget } from "./OrderImageQuick.tsx";

export type TrackWatchKindFilter = "all" | TrackWatchKind | "customs";

type Row = {
  pageId: string;
  name: string;
  platform: string;
  route: string;
  carrier: string;
  providerHint: string;
  trackingNo: string;
  /** v2.63.0 for 「承运商可能填错」 (and its 「忽略」, kept per package + carrier + number) */
  packageId?: string;
  /** v3.3.0 商品图：按订单取主图；不在服务端的单没有 */
  orderId?: string;
  carrierRaw: string;
  kind: TrackWatchKind | "ok" | "customs";
  reason: string;
  quietDays: number | null;
  eventAt: string;
  stageLabel: string;
  latest: string;
};

/** Rows per page: a full page of the table stays light to draw (about 1.4k elements). */
const TRACK_WATCH_PAGE_SIZE = 50;

const FILTERS: { key: TrackWatchKindFilter; label: string }[] = [
  { key: "all", label: "全部在途" },
  { key: "stale", label: "轨迹停更" },
  { key: "customs", label: "清关中" },
  { key: "no_tracking", label: "单号待回传" },
];

function stageLabelFor(s: Shipment): string {
  const col = homeColumnForShipment(s);
  if (col) return HOME_COLUMNS.find((c) => c.id === col)?.title || packageStageLabel(s.packageStage);
  return packageStageLabel(s.packageStage);
}

const PROVIDER_NAME_RE =
  /TrackingMore|17TRACK|Ship24|AfterShip|快递100|快递鸟|顺丰/;

function shipmentToOkRow(s: Shipment): Row {
  const pageId = s.pageId || s.id;
  const col = homeColumnForShipment(s);
  const carrierRaw = String(s.carrier || "").trim();
  const carrierBits = carrierRaw.split(" · ").map((p) => p.trim()).filter(Boolean);
  const providerFromCarrier = carrierBits.find((bit) => PROVIDER_NAME_RE.test(bit));
  const carrierName =
    carrierBits.find((bit) => !PROVIDER_NAME_RE.test(bit)) ||
    carrierBits[0] ||
    "—";
  return {
    pageId,
    name: s.name || s.item || pageId,
    platform: s.platform || "—",
    route: routeLine(s),
    carrier: carrierName,
    providerHint: providerFromCarrier || "",
    trackingNo: String(s.trackingNo || "").trim(),
    packageId: s.serverPackageId,
    orderId: s.serverOrderId,
    carrierRaw,
    kind: col === "customs" || s.packageStage === "customs" ? "customs" : "ok",
    reason: s.latest || "在途正常",
    quietDays: null,
    eventAt: s.eventAt || "",
    stageLabel: stageLabelFor(s),
    latest: s.latest || "—",
  };
}

export function TrackWatchBoard({
  shipments,
  apiOnline,
  onSelect,
  onPolled,
  kindFilter,
  onKindFilterChange,
  page = 1,
  onPageChange,
  restoreScrollY,
}: {
  shipments: Shipment[];
  apiOnline: boolean;
  onSelect?: (pageId: string) => void;
  onPolled?: () => void | Promise<void>;
  /** Controlled filter (survives detail open/close). */
  kindFilter: TrackWatchKindFilter;
  onKindFilterChange: (next: TrackWatchKindFilter) => void;
  /** Controlled page (1-based), so returning from detail lands on the same page. */
  page?: number;
  onPageChange?: (next: number) => void;
  /** Scroll Y to restore after returning from detail. */
  restoreScrollY?: number | null;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const restored = useRef(false);
  const { data: syncStatus } = useQuery({
    queryKey: boardKeys.syncStatus,
    queryFn: fetchSyncStatus,
    enabled: apiOnline,
    staleTime: 60_000,
  });
  const lastSyncAt = syncStatus?.daily?.lastOkAt || null;

  const report: TrackWatchReport = useMemo(
    () => trackWatchReportFor(shipments),
    [shipments],
  );

  const activeShipments = useMemo(
    () => shipments.filter((s) => !isShipmentDone(s)),
    [shipments],
  );

  const activeByPage = useMemo(() => {
    const m = new Map<string, Shipment>();
    for (const s of activeShipments) m.set(s.pageId || s.id, s);
    return m;
  }, [activeShipments]);

  const issueByPage = useMemo(() => {
    const m = new Map<string, (typeof report.items)[number]>();
    for (const item of report.items) m.set(item.pageId, item);
    return m;
  }, [report.items]);

  const customsCount = useMemo(
    () =>
      activeShipments.filter(
        (s) =>
          s.packageStage === "customs" || homeColumnForShipment(s) === "customs",
      ).length,
    [activeShipments],
  );

  const rows: Row[] = useMemo(() => {
    if (kindFilter === "all") {
      return activeShipments.map((s) => {
        const issue = issueByPage.get(s.pageId || s.id);
        if (issue) {
          const base = shipmentToOkRow(s);
          return {
            ...base,
            pageId: issue.pageId,
            name: issue.name || base.name,
            platform: issue.platform || base.platform,
            carrier: base.carrier,
            trackingNo: issue.trackingNo,
            kind: issue.kind,
            reason: issue.reason,
            quietDays: issue.quietDays,
            eventAt: issue.eventAt,
            stageLabel: stageLabelFor(s),
            latest: s.latest || issue.reason,
          };
        }
        return shipmentToOkRow(s);
      });
    }
    if (kindFilter === "customs") {
      return activeShipments
        .filter(
          (s) =>
            s.packageStage === "customs" ||
            homeColumnForShipment(s) === "customs",
        )
        .map((s) => {
          const issue = issueByPage.get(s.pageId || s.id);
          const base = shipmentToOkRow(s);
          if (!issue) return { ...base, kind: "customs" as const };
          return {
            ...base,
            kind: issue.kind,
            reason: issue.reason,
            quietDays: issue.quietDays,
            eventAt: issue.eventAt || base.eventAt,
            latest: s.latest || issue.reason,
          };
        });
    }
    return report.items
      .filter((i) => i.kind === kindFilter)
      .map((issue) => {
        const ship = activeByPage.get(issue.pageId);
        if (ship) {
          const base = shipmentToOkRow(ship);
          return {
            ...base,
            pageId: issue.pageId,
            name: issue.name || base.name,
            trackingNo: issue.trackingNo || base.trackingNo,
            kind: issue.kind,
            reason: issue.reason,
            quietDays: issue.quietDays,
            eventAt: issue.eventAt || base.eventAt,
            latest: ship.latest || issue.reason,
          };
        }
        return {
          pageId: issue.pageId,
          name: issue.name,
          platform: issue.platform,
          route: issue.platform || "路线待补全",
          carrier: issue.carrier || "—",
          providerHint: "",
          trackingNo: issue.trackingNo,
          packageId: issue.serverPackageId,
          orderId: issue.serverOrderId,
          carrierRaw: issue.carrier,
          kind: issue.kind,
          reason: issue.reason,
          quietDays: issue.quietDays,
          eventAt: issue.eventAt,
          stageLabel: "未知阶段",
          latest: issue.reason,
        };
      });
  }, [kindFilter, activeShipments, activeByPage, issueByPage, report.items]);

  const totalPages = Math.max(1, Math.ceil(rows.length / TRACK_WATCH_PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const visible = useMemo(
    () =>
      rows.slice(
        (currentPage - 1) * TRACK_WATCH_PAGE_SIZE,
        currentPage * TRACK_WATCH_PAGE_SIZE,
      ),
    [rows, currentPage],
  );

  // 商品主图（v3.3.0）：只取这一页的，和首页看板、我的转运同一个接口。
  const orderIds = useMemo(() => [...new Set(visible.map((r) => r.orderId).filter((x): x is string => Boolean(x)))].sort(), [visible]);
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, orderIds.join(",")],
    queryFn: () => fetchMainThumbs(orderIds),
    enabled: apiOnline && orderIds.length > 0,
    staleTime: 60_000,
    // 翻页、筛选时先留着已经有的图，不闪
    placeholderData: (prev) => prev,
  });
  const [image, setImage] = useState<ImageTarget | null>(null);
  const closeImage = useCallback(() => setImage(null), []);

  useEffect(() => {
    if (restoreScrollY == null || restored.current) return;
    restored.current = true;
    const y = restoreScrollY;
    requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: "auto" });
    });
  }, [restoreScrollY]);

  useEffect(() => {
    restored.current = false;
  }, [kindFilter]);

  async function runPoll() {
    if (!apiOnline || busy) return;
    setBusy(true);
    setMsg("正在轮询在途查件…");
    try {
      const result = await pollActiveTracks({ mode: "manual" });
      if (result.ok) {
        setMsg(
          `查件完成：轮询 ${result.polled ?? 0} · 新事件 ${result.inserted ?? 0}`,
        );
      } else {
        setMsg(result.message || "查件轮询失败");
      }
      await onPolled?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyTracking(pageId: string, trackingNo: string) {
    if (!trackingNo) return;
    try {
      await navigator.clipboard?.writeText(trackingNo);
      setCopiedId(pageId);
      window.setTimeout(() => setCopiedId((cur) => (cur === pageId ? null : cur)), 1500);
    } catch {
      /* ignore */
    }
  }

  const staleThresholdHours = Math.max(
    1,
    Math.round(report.staleAfterMs / 3_600_000),
  );

  function filterCount(key: TrackWatchKindFilter): number {
    if (key === "all") return report.totalActive;
    if (key === "customs") return customsCount;
    return report.counts[key];
  }

  return (
    <section
      className="section track-watch-section track-watch-stitch"
      aria-labelledby="track-watch-heading"
    >
      <h2 id="track-watch-heading" className="visually-hidden">
        物流动态检测
      </h2>
      <p className="visually-hidden">{summarizeTrackWatch(report)}</p>

      <div className="track-watch-board">
        <div className="track-watch-toolbar">
          <div className="track-watch-filters" role="group" aria-label="异常状态筛选">
            <span className="track-watch-filter-legend">异常状态筛选：</span>
            {FILTERS.map((f) => {
              const count = filterCount(f.key);
              return (
                <button
                  key={f.key}
                  type="button"
                  className="track-watch-filter"
                  aria-pressed={kindFilter === f.key}
                  onClick={() => onKindFilterChange(f.key)}
                >
                  {f.label}
                  <span className="track-watch-filter-count tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="btn-primary"
            disabled={!apiOnline || busy}
            onClick={() => void runPoll()}
          >
            {busy ? "查件中…" : "立即同步"}
          </button>
        </div>

        <p className="track-watch-threshold field-hint">
          阈值：超过 {staleThresholdHours} 小时无新轨迹 · 最近系统同步{" "}
          {lastSyncAt ? formatSyncClock(lastSyncAt) : "尚未同步"}
          {` · ${report.totalActive} 票在途`}
        </p>

        {msg ? (
          <p className="form-msg" role="status">
            {msg}
          </p>
        ) : null}

        {visible.length === 0 ? (
          <p className="empty">
            {activeShipments.length === 0
              ? "当前没有在途包裹。"
              : "这个筛选下没有记录。"}
          </p>
        ) : (
          <div className="track-watch-table-wrap">
            <table className="track-watch-table">
              <thead>
                <tr>
                  <th scope="col">商品和单号</th>
                  <th scope="col">承运商</th>
                  <th scope="col">当前阶段</th>
                  <th scope="col">最近物流事件</th>
                  <th scope="col">距上次轨迹</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item) => (
                  <tr
                    key={`${item.kind}:${item.pageId}`}
                    className="track-watch-tr"
                    data-kind={item.kind}
                    tabIndex={0}
                    onClick={() => onSelect?.(item.pageId)}
                    onKeyDown={(e) => {
                      // 行里的按钮（图片、复制）自己处理回车
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect?.(item.pageId);
                      }
                    }}
                  >
                      <td data-label="商品和单号">
                        <div className="track-watch-item">
                          <WatchThumb
                            name={item.name}
                            imageId={item.orderId ? thumbs.data?.[item.orderId] : undefined}
                            state={!item.orderId || !apiOnline ? "none" : thumbs.data ? "ready" : "loading"}
                            onOpen={(imageId) => setImage({ mode: imageId ? "view" : "add", imageId, orderId: item.orderId!, name: item.name, packageId: item.packageId })}
                          />
                          <div className="track-watch-product">
                            <span className="track-watch-name" title={item.name}>
                              {item.name}
                            </span>
                            <span className="track-watch-platform">{item.route}</span>
                            <span className="track-watch-track-row">
                              <code className="mono-track">{item.trackingNo || "待回传"}</code>
                              {item.trackingNo ? (
                                <button
                                  type="button"
                                  className="btn-ghost btn-sm track-watch-copy"
                                  aria-label={`复制单号 ${item.trackingNo}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void copyTracking(item.pageId, item.trackingNo);
                                  }}
                                >
                                  {copiedId === item.pageId ? "已复制" : "复制"}
                                </button>
                              ) : null}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td data-label="承运商">
                        <div className="track-watch-carrier">
                          <span>{item.carrier || "—"}</span>
                          {item.providerHint ? (
                            <span className="track-watch-provider-hint">
                              来源：{item.providerHint}
                            </span>
                          ) : null}
                          {item.kind !== "ok" ? (() => {
                            // v2.63.0 单号像别家的：提示一下，详情里可以一键改
                            const hint = carrierMismatch(item.carrier, item.trackingNo);
                            const dismissed = item.packageId
                              ? isMismatchDismissed(item.packageId, item.carrierRaw, item.trackingNo)
                              : false;
                            return hint && !dismissed ? (
                              <span className="trackwatch-carrier-hint" title={hint.reason}>
                                ⚠ 可能是 {hint.carrier}
                              </span>
                            ) : null;
                          })() : null}
                        </div>
                      </td>
                      <td data-label="当前阶段">
                        <span
                          className="track-watch-stage"
                          data-stage={item.stageLabel}
                        >
                          {item.stageLabel}
                        </span>
                        {item.kind === "no_tracking" ||
                        item.kind === "no_events" ? (
                          <span className="track-watch-kind-chip">
                            {trackWatchKindLabel(item.kind)}
                          </span>
                        ) : null}
                      </td>
                      <td data-label="最近物流事件" title={item.reason}>
                        <span className="track-watch-event">{item.latest}</span>
                      </td>
                      <td data-label="距上次轨迹" className="tabular-nums">
                        {item.kind === "stale" ? (
                          <span className="track-watch-stale-time">
                            <span className="track-watch-stale-icon" aria-hidden="true">
                              ⏱
                            </span>
                            {formatRelativeZh(item.eventAt)} · 停更
                          </span>
                        ) : item.eventAt ? (
                          formatRelativeZh(item.eventAt)
                        ) : (
                          "—"
                        )}
                      </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="track-watch-foot">
              <p className="field-hint">
                共 {rows.length} 条
                {kindFilter === "stale" ? "「轨迹停更」" : ""}
                {kindFilter === "customs" ? "「清关中」" : ""}
                记录 · 第 {currentPage} / {totalPages} 页 · 点击整行进入运单详情，返回时保留当前筛选、页码与位置
              </p>
              {totalPages > 1 ? (
                <div className="pager-actions">
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={currentPage <= 1}
                    onClick={() => {
                      onPageChange?.(currentPage - 1);
                      window.scrollTo({ top: 0 });
                    }}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={currentPage >= totalPages}
                    onClick={() => {
                      onPageChange?.(currentPage + 1);
                      window.scrollTo({ top: 0 });
                    }}
                  >
                    下一页
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
      {image ? <OrderImageQuick target={image} onClose={closeImage} onError={setMsg} /> : null}
    </section>
  );
}

/** 每行最前面的商品图：有图点开看大图，没图点一下添加（上传、粘贴、图片或商品页链接）。 */
function WatchThumb({ name, imageId, state, onOpen }: { name: string; imageId?: string; state: "ready" | "loading" | "none"; onOpen: (imageId?: string) => void }) {
  if (!imageId && state !== "ready") return <span className="track-watch-thumb" data-state={state} aria-hidden="true" />;
  const label = imageId ? `看「${name}」的图片` : `给「${name}」添加图片`;
  return (
    <button
      type="button"
      className="track-watch-thumb"
      data-state={imageId ? "image" : "add"}
      aria-label={label}
      title={imageId ? "点开看大图" : "添加图片：上传、粘贴，或贴图片 / 商品页链接"}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(imageId);
      }}
    >
      {imageId ? <img src={imageUrl(imageId, "thumb")} alt="" loading="lazy" /> : <span aria-hidden="true">＋<br />加图</span>}
    </button>
  );
}
