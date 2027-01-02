import { CarrierMismatchNote } from "./CarrierMismatchNote.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { FollowupLegForm } from "./FollowupLegForm.tsx";
import { removeLastLeg } from "../lib/legsApi.ts";
import { DetailWarehousePicker } from "./DetailWarehousePicker.tsx";
import { AiExplainCard } from "./AiExplainCard.tsx";
import { EtaCard } from "./EtaCard.tsx";
import { PackageCostsCard } from "./PackageCostsCard.tsx";
import { OrderParcelsCard } from "./OrderParcelsCard.tsx";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { DetailStockCard } from "./stock/DetailStockCard.tsx";
import { ProductImagesCard } from "./ProductImagesCard.tsx";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useState } from "react";
import { aiExplainKey, fetchExplanation } from "../lib/aiApi.ts";
import { numberEvents } from "../lib/aiExplain.ts";
import { legState, nowNote, timelineLight } from "../lib/detailLight.ts";
import { groupTimeline, mdTime, sameWords, type TimelineDay, type TimelineInput } from "../lib/detailTimes.ts";
import type { ApiTimelineEvent } from "../lib/orderTimeline.ts";
import type { PackageLight } from "../../shared/domain/packageLight.ts";
import type { Shipment } from "../types.ts";
import { DetailRoutePicker } from "./DetailRoutePicker.tsx";
import { StatusLight } from "./StatusLight.tsx";
import { TrackZh } from "./TrackZh.tsx";
import { useMailRefs } from "../lib/mailRefs.ts";
import { OrderMails } from "./OrderMails.tsx";
import type { Notify } from "./Toast.tsx";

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

function parsePlace(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parts = raw.split("·").map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[1] || null;
  return null;
}

function timelineRows(events: ApiTimelineEvent[]): TimelineInput[] {
  const seen = new Map<string, TimelineInput>();
  for (const e of events) {
    const occurred = e.occurredAt
      ? typeof e.occurredAt === "string"
        ? e.occurredAt
        : e.occurredAt.toISOString()
      : "";
    const title = String(e.summary || e.rawText || e.eventType || "物流事件").trim();
    const key = `${occurred}|${title}`;
    const same = seen.get(key);
    if (same) same.latest ||= e.latest;
    else seen.set(key, { key, title, occurredAt: occurred, place: parsePlace(e.rawText), raw: e.rawText ? String(e.rawText) : null, latest: e.latest });
  }
  return [...seen.values()];
}

export function DetailStitchBody({
  shipment,
  light,
  nowMs,
  events,
  orderEvents,
  loading,
  onOrdersChanged,
  onOpenCalendar,
  onOpenMap,
  trackProviderName,
  shipments,
  onOpenWarehouses,
  onNewWarehouse,
  onOpenSettingsSection,
  onNotify,
  siblingPackages,
  onSelectSibling,
  onOrderRead,
}: {
  shipment: Shipment;
  /** 这个包裹的状态灯，和标题旁边的是同一盏 */
  light: PackageLight;
  nowMs: number;
  /** 这个包裹自己的轨迹 */
  events: ApiTimelineEvent[];
  /** 包裹还没轨迹时：整张订单的记录，单独列在下面，不当成包裹的轨迹 */
  orderEvents: ApiTimelineEvent[];
  loading: boolean;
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
  onNotify?: Notify;
  /** 同一单的几个包裹（含这一个） */
  siblingPackages?: Shipment[];
  onSelectSibling?: (pageId: string) => void;
  onOrderRead?: (order: ApiOrder) => void;
}) {
  const [legs, setLegs] = useState<LegRow[]>([]);
  /** v2.58.0 加 / 删后续单号后重新读运输段 */
  const [legsRev, setLegsRev] = useState(0);
  const [adding, setAdding] = useState(false);
  const packageId = shipment.serverPackageId || "";
  const { orders: mailsOf } = useMailRefs({ orders: [shipment.serverOrderId] });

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
    // 单号、承运商、状态在别处改过（「编辑」「更新运单号」、查件），这里也要重读，不然还写着旧的（v3.10.0）
  }, [packageId, legsRev, shipment.trackingNo, shipment.carrierName, shipment.packageStage, shipment.packageLatest]);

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

  const timeline = useMemo(() => timelineRows(events), [events]);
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
  const orderDays = useMemo(() => groupTimeline(timelineRows(orderEvents), nowMs), [orderEvents, nowMs]);
  const { latest, lit } = timelineLight(
    days.flatMap((d) => d.rows),
    shipment.trackingSince,
  );
  const stale = light.staleHours != null;

  const dayList = (list: TimelineDay[]) =>
    list.map((day) => (
      <li key={day.day || "unknown"} className="detail-tl-day">
        <h4 className="detail-tl-day-label tabular-nums">{day.label.split(" ").map((w, i) => <Fragment key={w}>{i ? " " : ""}<span>{w}</span></Fragment>)}</h4>
        <ol className="detail-tl-rows">
          {day.rows.map((row) => {
            const newest = row.key === lit;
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
                <span className="detail-tl-dot">
                  {newest ? <StatusLight light={light} speak /> : <i className="detail-tl-old" data-future={row.future ? "true" : undefined} />}
                </span>
                <div className="detail-tl-body">
                  <div className="detail-tl-card">
                    <div className="detail-tl-top">
                      <div className="detail-tl-say">
                        <strong>{row.title}</strong>
                        <TrackZh text={row.title} />
                      </div>
                      {newest ? <span className="detail-tl-new">最新</span> : null}
                      {cited ? <span className="detail-tl-ai">✦ AI 引用 · 事件 {n}</span> : null}
                      <span className="detail-tl-rel tabular-nums">{row.relative}</span>
                    </div>
                    {row.place ? <p className="detail-tl-place">{row.place}</p> : null}
                    {row.key === latest && row.raw && !sameWords(row.raw, row.title) ? (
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
    ));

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
        {stale && lit ? (
          <p className="detail-tl-stale" role="note">
            <span>距今已 {light.staleHours! < 96 ? `${light.staleHours} 小时` : `${Math.floor(light.staleHours! / 24)} 天`}无新轨迹</span>
            <span className="tabular-nums">最后更新 {mdTime(shipment.eventAt)}</span>
          </p>
        ) : null}
        <ol className="detail-tl-days">
          {lit ? null : (
            <li className="detail-tl-row detail-tl-now" data-stale={stale ? "true" : undefined} data-alone={days.length ? undefined : "true"}>
              <span className="detail-tl-time">现在</span>
              <span className="detail-tl-dot">
                <StatusLight light={light} />
              </span>
              <div className="detail-tl-body">
                <div className="detail-tl-card">
                  <div className="detail-tl-top">
                    <strong>{light.text}</strong>
                  </div>
                  <p className="detail-tl-place">{loading ? "正在读取轨迹…" : nowNote(shipment, light, nowMs)}</p>
                </div>
              </div>
            </li>
          )}
          {dayList(days)}
        </ol>
        {orderDays.length ? (
          <>
            <p className="detail-tl-order">订单的记录（不是这个包裹的轨迹）</p>
            <ol className="detail-tl-days">{dayList(orderDays)}</ol>
          </>
        ) : null}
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
        <EtaCard shipment={shipment} parcels={siblingPackages?.length ?? 1} onChanged={onOrdersChanged} onOpenCalendar={onOpenCalendar} />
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
                carrier: (shipment.carrierName ?? shipment.carrier) || null,
                trackingNo: shipment.trackingNo || null,
                stage: shipment.packageStage || "in_transit",
                origin: null,
                destination: null,
                latestSummary: (shipment.packageLatest ?? shipment.latest) || null,
                closedAt: null,
              },
            ]).map((leg, i, all) => {
              const last = i === all.length - 1;
              const st = legState(leg.stage, last, light);
              return (
                <li
                  key={leg.id}
                  className="detail-stitch-leg"
                  data-active={last ? "true" : undefined}
                >
                  <div className="detail-stitch-leg-head">
                    <span className="detail-stitch-leg-seq">#{leg.seq}</span>
                    <span className="pk-state">
                      <StatusLight light={st.light} />
                      <span
                        className="detail-stitch-leg-stage"
                        data-state={last ? "active" : "done"}
                        data-stale={st.stale ? "true" : undefined}
                      >
                        {st.text}
                      </span>
                    </span>
                  </div>
                  <div className="detail-stitch-leg-track">
                    <code className="mono-track">{leg.trackingNo || "待回传"}</code>
                    {leg.trackingNo ? <CopyButton text={leg.trackingNo} /> : null}
                  </div>
                  <p className="field-hint">
                    {[leg.carrier, leg.latestSummary].filter(Boolean).join(" · ") ||
                      "—"}
                    <TrackZh text={leg.latestSummary} />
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
              <li className="detail-stitch-leg">
                <div className="detail-stitch-leg-head">
                  <span className="detail-stitch-leg-seq">国内派送段</span>
                  <span className="pk-state">
                    <StatusLight light={{ color: "none", title: "未开始" }} />
                    <span className="detail-stitch-leg-stage" data-state="pending">
                      未开始
                    </span>
                  </span>
                </div>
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

        {shipment.serverOrderId ? (
          <OrderParcelsCard
            key={`parcels-${shipment.serverOrderId}`}
            orderId={shipment.serverOrderId}
            packageId={packageId}
            siblings={siblingPackages?.length ? siblingPackages : [shipment]}
            nowMs={nowMs}
            onOpen={onSelectSibling}
            onNotify={onNotify}
            onOrderRead={onOrderRead}
            onOrdersChanged={onOrdersChanged}
          />
        ) : null}

        {shipment.serverOrderId ? <DetailStockCard key={shipment.serverOrderId} orderId={shipment.serverOrderId} onNotify={onNotify} onOrdersChanged={onOrdersChanged} /> : null}

        {packageId ? <PackageCostsCard packageId={packageId} orderId={shipment.serverOrderId} onNotify={onNotify} /> : null}

        <OrderMails
          mails={mailsOf[shipment.serverOrderId ?? ""]}
          wrap={(list) => (
            <section className="detail-stitch-route" aria-labelledby="detail-mails-h">
              <header className="detail-stitch-panel-head"><h3 id="detail-mails-h">来信</h3></header>
              {list}
            </section>
          )}
        />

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
