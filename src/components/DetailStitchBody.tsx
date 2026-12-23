import { CarrierMismatchNote } from "./CarrierMismatchNote.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { FollowupLegForm } from "./FollowupLegForm.tsx";
import { removeLastLeg } from "../lib/legsApi.ts";
import { DetailWarehousePicker } from "./DetailWarehousePicker.tsx";
import { AiExplainCard } from "./AiExplainCard.tsx";
import { EtaCard } from "./EtaCard.tsx";
import { PackageCostsCard } from "./PackageCostsCard.tsx";
import { DetailStockCard } from "./stock/DetailStockCard.tsx";
import { ProductImagesCard } from "./ProductImagesCard.tsx";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { aiExplainKey, fetchExplanation } from "../lib/aiApi.ts";
import { numberEvents } from "../lib/aiExplain.ts";
import {
  homeColumnForShipment,
  HOME_COLUMNS,
  isStaleShipment,
} from "../lib/homePipeline.ts";
import { groupTimeline, mdTime, type TimelineInput } from "../lib/detailTimes.ts";
import type { ApiTimelineEvent } from "../lib/orderTimeline.ts";
import { quietHoursSince } from "../lib/relativeTime.ts";
import { packageStageLabel } from "../lib/syncHealth.ts";
import type { Shipment } from "../types.ts";
import { DetailRoutePicker } from "./DetailRoutePicker.tsx";
import { useNow } from "../lib/useNow.ts";

type LegRow = {
  id: string;
  seq: number;
  carrier: string | null;
  trackingNo: string | null;
  stage: string;
  origin: string | null;
  destination: string | null;
  latestSummary: string | null;
  closedAt: string | null;
  /** v3 合箱发出的那一段 */
  consolidationId?: string | null;
};

function stageBadge(shipment: Shipment): string {
  const col = homeColumnForShipment(shipment);
  if (col) {
    return HOME_COLUMNS.find((c) => c.id === col)?.title || packageStageLabel(shipment.packageStage);
  }
  return packageStageLabel(shipment.packageStage);
}

function parsePlace(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parts = raw.split("·").map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[1] || null;
  return null;
}

export function DetailStitchBody({
  shipment,
  events,
  onOrdersChanged,
  onOpenCalendar,
  onOpenMap,
  trackProviderName,
  shipments,
  onOpenWarehouses,
  onNewWarehouse,
  onOpenSettingsSection,
  onNotify,
}: {
  shipment: Shipment;
  events: ApiTimelineEvent[];
  /** v2.40.0 时间线标题旁写数据源 */
  trackProviderName?: string | null;
  /** v2.19.0 预计送达改了之后刷新订单 */
  onOrdersChanged?: () => void | Promise<void>;
  onOpenCalendar?: () => void;
  /** v2.22.0 运输地图里看这票 */
  onOpenMap?: (packageId: string) => void;
  /** v2.52.0 全部包裹（选择仓库里数在仓票数）；没给就只算这一票 */
  shipments?: Shipment[];
  /** v2.52.0 始发仓库「管理转运仓库」 */
  onOpenWarehouses?: (warehouseId: string | null) => void;
  /** v2.52.0 选择仓库「＋ 新建自定义仓库」 */
  onNewWarehouse?: () => void;
  /** v2.54.0 AI 解读「去设置 · AI 模型」「查看日志」 */
  onOpenSettingsSection?: (section: "ai" | "ailog") => void;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
}) {
  const [legs, setLegs] = useState<LegRow[]>([]);
  /** v2.58.0 加 / 删后续单号后重新读运输段 */
  const [legsRev, setLegsRev] = useState(0);
  const [adding, setAdding] = useState(false);
  const packageId = shipment.serverPackageId || "";

  useEffect(() => {
    if (!packageId) {
      setLegs([]);
      return;
    }
    let live = true;
    void fetch(`/api/packages/${encodeURIComponent(packageId)}/legs`)
      .then((r) => r.json())
      .then((data: { ok?: boolean; legs?: LegRow[] }) => {
        if (!live || !data?.ok) return;
        setLegs(Array.isArray(data.legs) ? data.legs : []);
      })
      .catch(() => {
        if (live) setLegs([]);
      });
    return () => {
      live = false;
    };
  }, [packageId, legsRev]);

  const legsChanged = async (text: string) => {
    setAdding(false);
    setLegsRev((n) => n + 1);
    onNotify?.(text, "ok");
    await onOrdersChanged?.();
  };

  const removeLeg = async (leg: LegRow) => {
    if (!packageId) return;
    const ok = window.confirm(`删除第 ${leg.seq} 段（${leg.trackingNo || "无单号"}）？\n包裹的当前单号会换回上一段的；这一段已经查到的轨迹会留在时间线里。`);
    if (!ok) return;
    try {
      const r = await removeLastLeg(packageId, leg.id);
      await legsChanged(r.restoredTrackingNo ? `已删除，当前单号换回 ${r.restoredTrackingNo}` : "已删除这一段");
    } catch (e) {
      onNotify?.((e as Error).message, "error");
    }
  };

  const timeline = useMemo(() => {
    const seen = new Set<string>();
    const rows: TimelineInput[] = [];
    for (const e of events) {
      const occurred = e.occurredAt
        ? typeof e.occurredAt === "string"
          ? e.occurredAt
          : e.occurredAt.toISOString()
        : "";
      const title = String(e.summary || e.rawText || e.eventType || "物流事件").trim();
      const key = `${occurred}|${title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ key, title, occurredAt: occurred, place: parsePlace(e.rawText), raw: e.rawText ? String(e.rawText) : null });
    }
    return rows;
  }, [events]);
  const nowMs = useNow();
  // v2.54.0 AI 解读：事件编号（1 = 最早）、被引用的事件、点了哪条
  const numbered = useMemo(() => numberEvents(events), [events]);
  const nByKey = useMemo(() => new Map(numbered.map((e) => [e.key, e.n])), [numbered]);
  const explainState = useQuery({
    queryKey: aiExplainKey(packageId),
    queryFn: () => fetchExplanation(packageId),
    enabled: Boolean(packageId),
    staleTime: 30_000,
  });
  const citedN = useMemo(() => {
    const out = new Set<number>();
    const c = explainState.data?.explanation?.content;
    if (!c) return out;
    for (const sec of [c.status, c.judgement, c.next, c.advice]) {
      for (const r of sec?.refs ?? []) {
        const m = r.match(/^事件 (\d+)$/);
        if (m) out.add(Number(m[1]));
      }
    }
    return out;
  }, [explainState.data]);
  const [citeKey, setCiteKey] = useState<string | null>(null);
  const onCite = (key: string | null) => {
    setCiteKey(key);
    if (!key) return;
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-ev-key="${CSS.escape(key)}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };
  const days = useMemo(() => groupTimeline(timeline, nowMs), [timeline, nowMs]);

  const stale = isStaleShipment(shipment);
  const quietH = quietHoursSince(shipment.eventAt);
  const badge = stageBadge(shipment);
  // v2.52.0 去掉早期的占位地名（没记就直说），始发仓库交给 DetailWarehousePicker
  const legOrigin = legs.find((l) => l.origin)?.origin || null;
  const destination = legs.find((l) => l.destination)?.destination || "还没记录";

  return (
    <div className="detail-stitch-body">
      <div className="detail-stitch-main">
      {packageId ? (
        <AiExplainCard
          packageId={packageId}
          trackingNo={shipment.trackingNo || null}
          events={numbered}
          onCite={onCite}
          onOpenSettings={onOpenSettingsSection ? () => onOpenSettingsSection("ai") : undefined}
          onOpenLogs={onOpenSettingsSection ? () => onOpenSettingsSection("ailog") : undefined}
          onNotify={onNotify}
        />
      ) : null}
      {shipment.serverOrderId ? <ProductImagesCard shipment={shipment} /> : null}
      <section className="detail-stitch-timeline" aria-labelledby="detail-tl-h">
        <header className="detail-stitch-panel-head">
          <div>
            <h3 id="detail-tl-h">倒序物流时间线</h3>
            <p className="field-hint">
              按发生时间从新到旧 · 北京时间{trackProviderName ? ` · 数据源 ${trackProviderName}` : ""}
            </p>
          </div>
          <span className="detail-stitch-panel-meta tabular-nums">
            共 {timeline.length} 条轨迹
          </span>
        </header>
        {stale && quietH != null && timeline.length ? (
          <p className="detail-tl-stale" role="note">
            <span>⚠ 距今已 {quietH < 96 ? `${quietH} 小时` : `${Math.floor(quietH / 24)} 天`}无新轨迹</span>
            <span className="tabular-nums">最后更新 {mdTime(shipment.eventAt)}</span>
          </p>
        ) : null}
        {timeline.length === 0 ? (
          <p className="empty">还没有物流事件。</p>
        ) : (
          <ol className="detail-tl-days">
            {days.map((day, di) => (
              <li key={day.day || "unknown"} className="detail-tl-day">
                <h4 className="detail-tl-day-label tabular-nums">{day.label}</h4>
                <ol className="detail-tl-rows">
                  {day.rows.map((row, ri) => {
                    const newest = di === 0 && ri === 0;
                    const n = nByKey.get(row.key);
                    const cited = n != null && citedN.has(n);
                    return (
                      <li
                        key={row.key}
                        data-ev-key={row.key}
                        data-ai-focus={citeKey === row.key ? "true" : undefined}
                        className="detail-tl-row"
                        data-current={newest ? "true" : undefined}
                        data-stale={newest && stale ? "true" : undefined}
                      >
                        <span className="detail-tl-time tabular-nums" title={row.relative}>
                          {row.time}
                        </span>
                        <span className="detail-tl-dot" aria-hidden="true" />
                        <div className="detail-tl-body">
                          <div className="detail-tl-card">
                            <div className="detail-tl-top">
                              <strong>{row.title}</strong>
                              {newest ? <span className="detail-tl-new">最新</span> : null}
                              {cited ? <span className="detail-tl-ai">✦ AI 引用 · 事件 {n}</span> : null}
                              <span className="detail-tl-rel tabular-nums">{row.relative}</span>
                            </div>
                            {row.place ? <p className="detail-tl-place">{row.place}</p> : null}
                            {newest && row.raw && row.raw !== row.title ? (
                              <pre className="detail-stitch-raw" tabIndex={0}>
                                {row.raw}
                              </pre>
                            ) : null}
                          </div>
                          {row.gapToOlder ? <p className="detail-tl-gap tabular-nums">{row.gapToOlder}</p> : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </li>
            ))}
          </ol>
        )}
      </section>
      </div>

      <aside className="detail-stitch-aside">
        <CarrierMismatchNote
          key={`${shipment.serverPackageId || ""}|${shipment.carrierName || ""}|${shipment.trackingNo || ""}`}
          packageId={shipment.serverPackageId}
          carrier={shipment.carrierName ?? ""}
          trackingNo={shipment.trackingNo || ""}
          onChanged={onOrdersChanged}
          onNotify={onNotify}
        />
        <EtaCard shipment={shipment} onChanged={onOrdersChanged} onOpenCalendar={onOpenCalendar} />
        <section className="detail-stitch-legs" aria-labelledby="detail-legs-h">
          <header className="detail-stitch-panel-head">
            <h3 id="detail-legs-h">运输段与单号</h3>
            <span className="detail-stitch-panel-meta tabular-nums">
              共 {Math.max(legs.length, 1)} 段
            </span>
          </header>
          <ol className="detail-stitch-leg-list">
            {(legs.length ? legs : [
              {
                id: "current",
                seq: 1,
                carrier: shipment.carrier || null,
                trackingNo: shipment.trackingNo || null,
                stage: shipment.packageStage || "in_transit",
                origin: null,
                destination: null,
                latestSummary: shipment.latest || null,
                closedAt: null,
              },
            ]).map((leg) => {
              const active = !leg.closedAt;
              // v2.58.0 收尾的段：签收 / 到仓 / 取消照实写，其它是交给了下一段（如手动加入后续单号）
              const label = active
                ? badge
                : ["delivered", "at_warehouse", "cancelled"].includes(leg.stage)
                  ? packageStageLabel(leg.stage)
                  : "已交接";
              return (
                <li
                  key={leg.id}
                  className="detail-stitch-leg"
                  data-active={active ? "true" : undefined}
                >
                  <div className="detail-stitch-leg-head">
                    <span className="detail-stitch-leg-seq">#{leg.seq}</span>
                    <span
                      className="detail-stitch-leg-stage"
                      data-state={active ? "active" : "done"}
                    >
                      {active ? "⏱ " : "✓ "}
                      {label}
                    </span>
                  </div>
                  <div className="detail-stitch-leg-track">
                    <code className="mono-track">{leg.trackingNo || "待回传"}</code>
                    {leg.trackingNo ? <CopyButton text={leg.trackingNo} /> : null}
                  </div>
                  <p className="field-hint">
                    {[leg.carrier, leg.latestSummary].filter(Boolean).join(" · ") ||
                      "—"}
                  </p>
                  {leg.consolidationId ? (
                    <p className="field-hint">合箱发出。改单号或拆开，在「我的转运」的「合好的箱子」里。</p>
                  ) : packageId && legs.length > 1 && leg.id === legs.at(-1)?.id ? (
                    <button type="button" className="detail-leg-remove" onClick={() => void removeLeg(leg)}>
                      删除这一段
                    </button>
                  ) : null}
                </li>
              );
            })}
            {legs.length === 1 && !legs[0]?.closedAt && !adding ? (
              <li className="detail-stitch-leg" data-pending="true">
                <div className="detail-stitch-leg-head">
                  <span className="detail-stitch-leg-seq">国内派送段</span>
                  <span className="detail-stitch-leg-stage" data-state="pending">
                    未开始
                  </span>
                </div>
                <span className="detail-stitch-leg-wait">⏱ 待回传</span>
                <p className="field-hint">清关放行后由转运商回传国内单号</p>
                {packageId ? (
                  <button type="button" className="detail-leg-add-inline" onClick={() => setAdding(true)}>
                    ＋ 手动填写国内单号
                  </button>
                ) : null}
              </li>
            ) : null}
          </ol>
          {packageId ? (
            adding ? (
              <FollowupLegForm
                packageId={packageId}
                nextSeq={Math.max(legs.length, 1) + 1}
                onDone={(no) => void legsChanged(`已加入第 ${Math.max(legs.length, 1) + 1} 段 ${no}，之后按新单号查件`)}
                onCancel={() => setAdding(false)}
              />
            ) : legs.length === 1 && !legs[0]?.closedAt ? null : (
              <button type="button" className="detail-leg-add" onClick={() => setAdding(true)}>
                ＋ 添加后续单号
              </button>
            )
          ) : null}
        </section>

        {shipment.serverOrderId ? <DetailStockCard key={shipment.serverOrderId} orderId={shipment.serverOrderId} onNotify={onNotify} onOrdersChanged={onOrdersChanged} /> : null}

        {packageId ? <PackageCostsCard packageId={packageId} onNotify={onNotify} /> : null}

        <section className="detail-stitch-route" aria-labelledby="detail-route-h">
          <header className="detail-stitch-panel-head">
            <h3 id="detail-route-h">收发路线</h3>
            {onOpenMap && packageId && shipment.packageStage !== "delivered" && shipment.packageStage !== "cancelled" ? (
              <button type="button" className="detail-route-map" onClick={() => onOpenMap(packageId)}>
                在地图上看
              </button>
            ) : null}
          </header>
          <dl className="detail-stitch-route-dl">
            {packageId ? <DetailRoutePicker shipment={shipment} /> : null}
            {packageId ? (
              <DetailWarehousePicker
                shipment={shipment}
                shipments={shipments ?? [shipment]}
                legOrigin={legOrigin}
                onManage={onOpenWarehouses}
                onCreate={onNewWarehouse}
              />
            ) : (
              <div>
                <dt>始发仓库</dt>
                <dd>{legOrigin || "还没记录"}</dd>
              </div>
            )}
            <div>
              <dt>目的收货地</dt>
              <dd>{destination}</dd>
            </div>
          </dl>
        </section>
      </aside>
    </div>
  );
}

export { stageBadge };
