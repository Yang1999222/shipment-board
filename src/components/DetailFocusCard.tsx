/**
 * v2.46.0 运单详情「当前焦点状态」（Stitch v1.7.1 `_74`「优先跟进摘要」）。
 * 左：现在卡在哪、和同口岸近 30 票比快慢、预计送达、下一步（联系承运商 / 核实国内段单号）。
 * 右：最新一条轨迹和承运商原文，分开写「系统同步时间」和「轨迹发生时间」。
 * 判断在 `src/domain/detailFocus.ts`；口岸统计 `GET /api/customs/ports`。
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { needsText } from "../../shared/domain/needsAction.ts";
import { customsWindow, detailFocus, type FocusEvent } from "../domain/detailFocus.ts";
import { eventPlace } from "../domain/places.ts";
import { carrierSite } from "../lib/carrierSite.ts";
import { etaCountdown, mdTime, toMs, weekdayOfDay, sameWords } from "../lib/detailTimes.ts";
import { CUSTOMS_PORTS_KEY, dayZh, etaKey, fetchCustomsPorts, fetchPackageEta, shanghaiToday, warehouseText } from "../lib/etaApi.ts";
import { overdueDays, overdueText } from "../../shared/domain/arrival.ts";
import { FUTURE_GRACE_MS, quietSince, type PackagePhase } from "../../shared/domain/packageLight.ts";
import { lightPackageOf } from "../lib/shipmentLight.ts";
import { FORWARDING_KEY, fetchForwarding, forwardingFor, presetForwardingSearch } from "../lib/forwardingApi.ts";
import { fetchPackageTrackMeta } from "../lib/ordersApi.ts";
import type { ApiTimelineEvent } from "../lib/orderTimeline.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import type { Shipment } from "../types.ts";
import { TrackZh } from "./TrackZh.tsx";

export function DetailFocusCard({
  shipment,
  events,
  phase,
  nowMs,
  providerHint,
  onOpenCalendar,
  onOpenForwarding,
}: {
  shipment: Shipment;
  events: ApiTimelineEvent[];
  phase: PackagePhase;
  nowMs: number;
  providerHint?: string | null;
  onOpenCalendar?: () => void;
  onOpenForwarding?: () => void;
}) {
  const packageId = shipment.serverPackageId || "";
  const server = shipment.source === "server" && Boolean(packageId);
  const delivered = phase === "delivered" || phase === "cancelled";
  const ports = useQuery({ queryKey: CUSTOMS_PORTS_KEY, queryFn: fetchCustomsPorts, enabled: server && !delivered, staleTime: 5 * 60_000 });
  const eta = useQuery({ queryKey: [...etaKey(packageId), "focus", shipment.eta, shipment.rowVersion ?? 0], queryFn: () => fetchPackageEta(packageId), enabled: server && !delivered });
  const meta = useQuery({ queryKey: ["track-meta", packageId], queryFn: () => fetchPackageTrackMeta(packageId), enabled: server, staleTime: 30_000 });
  const fwd = useQuery({ queryKey: FORWARDING_KEY, queryFn: fetchForwarding, enabled: server && !delivered, staleTime: 60_000 });

  const evs = useMemo(
    () =>
      events.flatMap((e): FocusEvent[] => {
        const at = toMs(e.occurredAt ?? null);
        return at == null ? [] : [{ at, summary: e.summary || "", raw: e.rawText ?? null }];
      }),
    // ports.data 变了要重算：自定义地名装上后才认得出口岸
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, ports.data],
  );
  const focus = useMemo(
    () => detailFocus({ events: evs, phase, quietSince: quietSince(lightPackageOf(shipment), nowMs), nowMs, portStats: ports.data?.ports, trip: ports.data?.trips?.[packageId] }),
    [evs, phase, shipment, packageId, nowMs, ports.data],
  );
  if (!focus) return null;

  // 比现在晚的不算最新（focus 不是 null，一定有一条不晚的）
  const last = evs.filter((e) => e.at <= nowMs + FUTURE_GRACE_MS).sort((a, b) => b.at - a.at)[0]!;
  const lastPlace = eventPlace(last.summary, last.raw);
  const lastIso = new Date(last.at).toISOString();
  const syncedAt = meta.data?.lastTrackedAt || null;
  const site = carrierSite(shipment.carrier, shipment.trackingNo);
  /** 「UPS 官网」这种名字，按钮里已经写了官网，不重复 */
  const siteName = site?.label.replace(/\s*官网$/, "") ?? "";
  const f = forwardingFor(shipment, fwd.data);
  // 到了清关才会有国内段单号：清关中或已经转国内派送、走转运、还没填国内段单号
  const arrived = customsWindow(evs, { delivered: false }) != null;
  const canVerify = Boolean(onOpenForwarding && fwd.data && f.forwarder !== "other" && !f.domesticTrackingNo && arrived && shipment.trackingNo);
  const nowYear = new Date(nowMs).getFullYear();

  const v = eta.data;
  const today = shanghaiToday(nowMs);
  let etaMain = "待定";
  let etaSub = "";
  let etaLabel = "预计送达";
  if (v?.eta) {
    const day = v.eta.slice(0, 10);
    const late = overdueDays(day, today);
    etaMain = late ? overdueText(day, late) : `${dayZh(day, nowYear)} ${weekdayOfDay(day)}`;
    etaSub = late ? "" : etaCountdown(day, nowMs);
    if (v.manual) etaLabel = "预计送达（手动设定）";
  } else if (v?.estimate) {
    const e = v.estimate;
    const late = overdueDays(e.likely, today);
    etaMain = late ? overdueText(e.likely, late, true) : e.from === e.to ? dayZh(e.likely, nowYear) : `${dayZh(e.from, nowYear)} – ${dayZh(e.to, nowYear)}`;
    etaSub = late ? "" : `最可能 ${dayZh(e.likely, nowYear)} ${weekdayOfDay(e.likely)}（${etaCountdown(e.likely, nowMs)}）`;
    etaLabel = "预计送达（系统估算）";
  }

  const wh = v?.warehouse && !v.warehouse.arrived && v.warehouse.day ? v.warehouse.day : null;
  if (wh) etaSub = [etaSub, warehouseText({ day: wh, arrived: false }, today)].filter(Boolean).join("；");

  const nextText = focus.next.action === "needs" ? needsText(focus.next.needs) : focus.next.action === "contact" ? "联系承运商" : focus.next.action === "wait" ? "等待放行" : "";

  return (
    <section className="dfc" aria-label="优先跟进摘要">
      <div className="dfc-main" data-tone={focus.tone}>
        <div className="dfc-status">
          <span className="dfc-eyebrow">当前焦点状态</span>
          <h3 className="dfc-headline">{focus.headline}</h3>
          <p className="dfc-detail">{focus.detail}</p>
        </div>
        <div className="dfc-eta">
          <div>
            <span className="dfc-k">{etaLabel}</span>
            <span className="dfc-eta-main tabular-nums">{etaMain}</span>
            {etaSub ? <span className="dfc-sub">{etaSub}</span> : null}
          </div>
          {onOpenCalendar ? (
            <button type="button" className="tm-link dfc-cal" onClick={onOpenCalendar}>
              日历查看 ›
            </button>
          ) : null}
        </div>
        {nextText ? (
          <p className="dfc-next" data-action={focus.next.action}>
            <strong>下一步：{nextText}</strong>
            {focus.next.hint ? <span> · {focus.next.hint}</span> : null}
          </p>
        ) : null}
        {site || canVerify ? (
          <div className="dfc-actions">
            {site ? (
              <a
                className={focus.next.action === "contact" || focus.next.action === "needs" ? "btn-primary btn-sm" : "btn-ghost btn-sm"}
                href={site.url}
                target="_blank"
                rel="noreferrer noopener"
                title={`在 ${siteName} 官网查这个单号`}
              >
                去 {siteName} 官网查 ↗
              </a>
            ) : null}
            {canVerify ? (
              <button
                type="button"
                className="btn-ghost btn-sm"
                title="国内段单号还没填：到「我的转运」里找到这票补上"
                onClick={() => {
                  presetForwardingSearch(shipment.trackingNo);
                  onOpenForwarding!();
                }}
              >
                核实国内段单号
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="dfc-latest">
        <header className="dfc-latest-head">
          <h3>最新轨迹与承运商原文</h3>
          {providerHint ? <span className="dfc-src">数据源 {providerHint}</span> : null}
        </header>
        <dl className="dfc-times">
          <div>
            <dt>系统同步时间</dt>
            <dd className="tabular-nums">{syncedAt ? `${formatRelativeZh(syncedAt, nowMs)}（${mdTime(syncedAt)}）` : "还没同步过"}</dd>
          </div>
          <div data-tone={focus.tone}>
            <dt>轨迹发生时间</dt>
            <dd className="tabular-nums">
              {formatRelativeZh(lastIso, nowMs)}（{mdTime(lastIso)}）
            </dd>
          </div>
        </dl>
        <div className="dfc-event">
          <p className="dfc-event-head">
            {lastPlace ? <span className="dfc-place">{lastPlace.label}</span> : null}
            <span>{last.summary || "（没有摘要）"}</span>
          </p>
          <TrackZh text={last.summary} />
          {last.raw?.trim() && !sameWords(last.raw, last.summary) ? <p className="dfc-raw">{last.raw}</p> : null}
        </div>
      </div>
    </section>
  );
}
