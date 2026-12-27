import { useEffect, useRef, useState } from "react";
import {
  correctServerPackageStage,
  fetchPackageTrackMeta,
  openServerPackageLeg,
  refreshServerPackage,
  setServerPackageTracking,
  type RefreshPackageResult,
} from "../lib/ordersApi.ts";
import { formatProviderFailure } from "../lib/providerErrors.ts";
import {
  formatSyncClock,
  packageStageLabel,
} from "../lib/syncHealth.ts";
import {
  getTrackAutoCacheAt,
  markTrackAutoCache,
  shouldAutoRefreshTrack,
} from "../lib/trackRefreshPolicy.ts";
import {
  carrierOfficialUrl,
  seventeenTrackUrl,
} from "../lib/tracking.ts";
import { ManualTrackingForm } from "./ManualTrackingForm.tsx";

type SaidAt = "track" | "leg" | "query" | "stage";

export function ServerTrackPanel({
  packageId,
  trackingNo,
  carrier,
  status,
  filterTag,
  stage,
  lastEventAt: lastEventAtProp,
  onRefreshed,
  autoRefresh = false,
}: {
  packageId: string;
  trackingNo?: string;
  /** 存着的承运商（Shipment.carrierName），没填就是空；不要传带单号的 Shipment.carrier */
  carrier?: string;
  status?: string;
  filterTag?: string;
  /** Package transport segment — not the same clock as last provider pull. */
  stage?: string;
  /** Latest logistics event occurredAt from the board card (optional seed). */
  lastEventAt?: string | null;
  onRefreshed: () => void | Promise<void>;
  /** When true, may query TrackingMore once on mount (policy gated). */
  autoRefresh?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  /** 做完、没做成的话写在点的那个按钮下面：面板很长，写在最底下看不到（v3.10.0） */
  const [said, setSaid] = useState<{ at: SaidAt; text: string; bad?: boolean } | null>(null);
  // 换了包裹，上一个包裹的结果不留
  const [saidFor, setSaidFor] = useState(packageId);
  if (saidFor !== packageId) {
    setSaidFor(packageId);
    setSaid(null);
  }
  /** 页面自己查件时说的，不盖掉刚点的那一下的结果 */
  const sayAuto = (text: string) => setSaid((cur) => (cur && cur.at !== "query" ? cur : { at: "query", text }));
  const saidAt = (at: SaidAt) =>
    said?.at === at ? (
      <p className={said.bad ? "form-msg form-msg-error" : "form-msg"} role={said.bad ? "alert" : "status"}>
        {said.text}
      </p>
    ) : null;
  const [last, setLast] = useState<RefreshPackageResult | null>(null);
  const [lastTrackedAt, setLastTrackedAt] = useState<string | null>(null);
  const [lastEventAt, setLastEventAt] = useState<string | null>(
    lastEventAtProp || null,
  );
  const [liveStage, setLiveStage] = useState<string | undefined>(stage);
  const [legs, setLegs] = useState<
    Array<{
      id?: string;
      seq: number;
      stage: string;
      carrier?: string | null;
      trackingNo?: string | null;
      closedAt?: string | null;
    }>
  >([]);
  const [recentEvents, setRecentEvents] = useState<
    Array<{
      id: string;
      summary: string;
      packageLegId?: string | null;
      occurredAt?: string | null;
    }>
  >([]);
  const [correctTo, setCorrectTo] = useState("in_transit");
  const [correctReason, setCorrectReason] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const [legCarrier, setLegCarrier] = useState("");
  const [legTrack, setLegTrack] = useState("");
  const [openingLeg, setOpeningLeg] = useState(false);
  const [savingTrack, setSavingTrack] = useState(false);
  const [liveTrackingNo, setLiveTrackingNo] = useState(trackingNo || "");
  const autoDone = useRef(false);

  async function reloadMeta() {
    const meta = await fetchPackageTrackMeta(packageId);
    if (!meta) return;
    setLastTrackedAt(meta.lastTrackedAt || null);
    if (meta.lastEventAt) setLastEventAt(meta.lastEventAt);
    if (meta.stage) setLiveStage(meta.stage);
    if (Array.isArray(meta.legs)) {
      setLegs(
        meta.legs.map((l) => ({
          id: l.id,
          seq: Number(l.seq) || 0,
          stage: String(l.stage || ""),
          carrier: l.carrier,
          trackingNo: l.trackingNo,
          closedAt: l.closedAt
            ? typeof l.closedAt === "string"
              ? l.closedAt
              : String(l.closedAt)
            : null,
        })),
      );
    }
    if (Array.isArray(meta.recentEvents)) {
      setRecentEvents(meta.recentEvents);
    }
  }

  async function refresh(
    reason: "manual" | "auto" = "manual",
    /** 刚存完运单号接着查：结果写在运单号那一格下面，开头带上「已保存」 */
    justSaved?: string,
  ) {
    const say = (text: string, bad?: boolean) => reason === "auto" ? sayAuto(text) : setSaid({ at: justSaved ? "track" : "query", text: justSaved ? `运单号已保存。${text}` : text, bad: bad && !justSaved });
    const trackForQuery = justSaved ?? liveTrackingNo;
    if (!trackForQuery) {
      if (reason === "manual") {
        say("当前包裹没有运单号，请先在上方手动加入运单。", true);
      }
      return;
    }
    setLoading(true);
    if (reason === "auto") say("正在自动查询物流动态…");
    else if (justSaved) say("正在查物流动态…");
    else setSaid(null);
    try {
      // Manual always forces provider; auto respects server cache/cooldown.
      const data = await refreshServerPackage(packageId, {
        force: reason === "manual",
      });
      setLast(data);
      if (data.lastTrackedAt) setLastTrackedAt(data.lastTrackedAt);
      if (data.stage) setLiveStage(data.stage);
      if (data.ok) {
        if (reason === "auto") {
          markTrackAutoCache(packageId);
        }
        if (data.skippedProvider || data.cached) {
          say(data.message || "已使用缓存轨迹。");
        } else {
          say(
            `${reason === "auto" ? "已自动刷新" : "已刷新"}轨迹（供应商：${data.provider || "unknown"}；新增 ${data.inserted ?? 0}，跳过 ${data.skipped ?? 0}）。`,
          );
          await onRefreshed();
        }
      } else {
        say(
          formatProviderFailure({
            message: data.message || "查询失败或暂无轨迹；不会判定包裹丢失。",
            errorClass: data.errorClass,
            provider: data.provider,
          }),
          reason === "manual",
        );
        // Still refresh board in case partial writes happened.
        await onRefreshed();
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      setLoading(false);
    }
  }

  // 从别的页面回来时会再跑一次（v3.4.0）：还是这个包裹就只重读，不清空、不再自动查一次，刷新结果留着。
  const shownKey = useRef("");
  useEffect(() => {
    const key = JSON.stringify([packageId, stage, lastEventAtProp, trackingNo]);
    if (shownKey.current !== key) {
      shownKey.current = key;
      autoDone.current = false;
      setLiveStage(stage);
      setLiveTrackingNo(trackingNo || "");
      setLastTrackedAt(null);
      setLastEventAt(lastEventAtProp || null);
    }
    let cancelled = false;
    (async () => {
      const meta = await fetchPackageTrackMeta(packageId);
      if (cancelled || !meta) return;
      setLastTrackedAt(meta.lastTrackedAt || null);
      if (meta.lastEventAt) setLastEventAt(meta.lastEventAt);
      if (meta.stage) setLiveStage(meta.stage);
      if (Array.isArray(meta.legs)) {
        setLegs(
          meta.legs.map((l) => ({
            seq: Number(l.seq) || 0,
            stage: String(l.stage || ""),
            carrier: l.carrier,
            trackingNo: l.trackingNo,
            closedAt: l.closedAt
              ? typeof l.closedAt === "string"
                ? l.closedAt
                : String(l.closedAt)
              : null,
          })),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [packageId, stage, lastEventAtProp, trackingNo]);

  useEffect(() => {
    if (autoDone.current) return;
    const decision = shouldAutoRefreshTrack({
      autoRefresh,
      trackingNo,
      status,
      filterTag,
      stage: liveStage || stage,
      lastAutoAtMs: getTrackAutoCacheAt(packageId),
    });
    if (!decision.refresh) {
      autoDone.current = true;
      if (decision.reason === "terminal") {
        sayAuto("已签收/已完成，使用已有轨迹（未自动查询物流商）。");
      } else if (decision.reason === "cooldown") {
        sayAuto("近期已自动查询过，使用缓存（可手动刷新）。");
      }
      return;
    }
    if (!packageId || !liveTrackingNo) return;
    autoDone.current = true;
    void refresh("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per package mount
  }, [autoRefresh, packageId, liveTrackingNo, status, filterTag, liveStage, stage]);

  const official = liveTrackingNo
    ? carrierOfficialUrl(liveTrackingNo, carrier)
    : null;
  const aggregate = liveTrackingNo ? seventeenTrackUrl(liveTrackingNo) : null;
  const missingTrack = !String(liveTrackingNo || "").trim();

  return (
    <div className="local-panel">
      <div className="local-panel-head">
        <p className="local-badge">服务端包裹</p>
      </div>
      <ManualTrackingForm
        title={missingTrack ? "手动加入运单" : "更新运单号"}
        hint={
          missingTrack
            ? "当前包裹还没有运单号；补全后即可刷新物流动态。"
            : "改写当前运输段上的运单号（换段请用下方「开启下一段」）。"
        }
        submitLabel={missingTrack ? "加入运单" : "保存运单号"}
        initialTrackingNo={liveTrackingNo}
        initialCarrier={carrier || ""}
        busy={savingTrack}
        said={saidAt("track")}
        onSubmit={async ({ trackingNo: nextTrack, carrier: nextCarrier }) => {
          setSavingTrack(true);
          setSaid(null);
          try {
            const result = await setServerPackageTracking(packageId, {
              trackingNo: nextTrack,
              carrier: nextCarrier || undefined,
            });
            if (!result.ok) {
              setSaid({ at: "track", text: result.message || "写入运单号失败", bad: true });
              return;
            }
            setLiveTrackingNo(nextTrack);
            setSaid({ at: "track", text: result.message || "运单号已保存。" });
            await reloadMeta();
            await onRefreshed();
            // Fill-then-query: pull provider events once the waybill exists.
            setSavingTrack(false);
            await refresh("manual", nextTrack);
            return;
          } catch (err) {
            setSaid({ at: "track", text: err instanceof Error ? err.message : String(err), bad: true });
          } finally {
            setSavingTrack(false);
          }
        }}
      />
      <p className="field-hint track-meta-line">
        运输段：{packageStageLabel(liveStage || stage)}
        {" · "}
        运单：{liveTrackingNo || "（未填）"}
        {" · "}
        最近物流事件：{formatSyncClock(lastEventAt)}
        {" · "}
        上次拉轨迹：{formatSyncClock(lastTrackedAt)}
      </p>
      {legs.length ? (
        <ul className="field-hint" aria-label="运输段列表">
          {legs.map((leg) => (
            <li key={leg.id || leg.seq}>
              #{leg.seq} {packageStageLabel(leg.stage)}
              {leg.carrier ? ` · ${leg.carrier}` : ""}
              {leg.trackingNo ? ` · ${leg.trackingNo}` : ""}
              {leg.closedAt ? " · 已结束" : " · 进行中"}
            </li>
          ))}
        </ul>
      ) : null}
      {recentEvents.length ? (
        <ul className="field-hint" aria-label="近期轨迹（按段）">
          {recentEvents.slice(0, 8).map((ev) => {
            const leg = legs.find((l) => l.id && l.id === ev.packageLegId);
            const legTag = leg ? `#${leg.seq}` : ev.packageLegId ? "段" : "包裹";
            return (
              <li key={ev.id}>
                [{legTag}] {ev.summary}
                {ev.occurredAt ? ` · ${formatSyncClock(ev.occurredAt)}` : ""}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="fulfillment-confirm">
        <p className="field-hint">开启下一段运输（到仓后换运单）</p>
        <label>
          承运
          <input
            value={legCarrier}
            onChange={(e) => setLegCarrier(e.target.value)}
            disabled={openingLeg}
          />
        </label>
        <label>
          运单号
          <input
            value={legTrack}
            onChange={(e) => setLegTrack(e.target.value)}
            disabled={openingLeg}
          />
        </label>
        <button
          type="button"
          className="btn-primary"
          disabled={openingLeg || !legTrack.trim() || !packageId}
          onClick={() => {
            void (async () => {
              setOpeningLeg(true);
              setSaid(null);
              try {
                const result = await openServerPackageLeg(packageId, {
                  carrier: legCarrier.trim() || undefined,
                  trackingNo: legTrack.trim(),
                  stage: "in_transit",
                });
                if (!result.ok) {
                  setSaid({ at: "leg", text: result.message || "开启运输段失败", bad: true });
                  return;
                }
                setLegTrack("");
                setSaid({ at: "leg", text: result.leg ? `已开启运输段 #${result.leg.seq}` : "已开启运输段" });
                await reloadMeta();
                await onRefreshed();
              } catch (err) {
                setSaid({ at: "leg", text: err instanceof Error ? err.message : String(err), bad: true });
              } finally {
                setOpeningLeg(false);
              }
            })();
          }}
        >
          {openingLeg ? "提交中…" : "开启下一段"}
        </button>
        {saidAt("leg")}
      </div>
      <div className="local-status-row">
        <button
          type="button"
          className="btn-primary"
          onClick={() => void refresh("manual")}
          disabled={loading || !packageId}
        >
          {loading ? "查询中…" : "刷新物流动态"}
        </button>
      </div>
      {saidAt("query")}
      {last?.message && last.ok === false && !said?.text.includes(last.message) ? <p className="field-hint">{last.message}</p> : null}
      <div className="fulfillment-confirm">
        <p className="field-hint">阶段更正（T10，可审计；可回退误签收）</p>
        <label>
          目标阶段
          <select
            value={correctTo}
            onChange={(e) => setCorrectTo(e.target.value)}
            disabled={correcting}
          >
            <option value="pending_ship">待发货</option>
            <option value="in_transit">运输中</option>
            <option value="awaiting_pickup">待取件</option>
            <option value="at_warehouse">待集运 / 到仓</option>
            <option value="delivered">已签收</option>
            <option value="cancelled">已取消</option>
            <option value="unknown">未知</option>
          </select>
        </label>
        <label>
          原因
          <input
            value={correctReason}
            onChange={(e) => setCorrectReason(e.target.value)}
            placeholder="例如：承运商误标签收"
            disabled={correcting}
          />
        </label>
        <button
          type="button"
          className="btn-complete"
          disabled={correcting || !correctReason.trim() || !packageId}
          onClick={() => {
            void (async () => {
              setCorrecting(true);
              setSaid(null);
              try {
                const result = await correctServerPackageStage(packageId, {
                  toStage: correctTo,
                  reason: correctReason.trim(),
                });
                if (!result.ok) {
                  setSaid({ at: "stage", text: result.message || "阶段更正失败", bad: true });
                  return;
                }
                if (result.toStage) setLiveStage(result.toStage);
                setCorrectReason("");
                setSaid({
                  at: "stage",
                  text: result.unchanged ? "阶段未变化" : `已更正：${packageStageLabel(result.fromStage)} → ${packageStageLabel(result.toStage)}`,
                });
                await onRefreshed();
              } catch (err) {
                setSaid({ at: "stage", text: err instanceof Error ? err.message : String(err), bad: true });
              } finally {
                setCorrecting(false);
              }
            })();
          }}
        >
          {correcting ? "提交中…" : "提交更正"}
        </button>
        {saidAt("stage")}
      </div>
      <div className="detail-links local-links">
        {official ? (
          <a href={official} target="_blank" rel="noreferrer">
            承运商官网轨迹
          </a>
        ) : null}
        {aggregate ? (
          <a href={aggregate} target="_blank" rel="noreferrer">
            17TRACK 查询
          </a>
        ) : null}
      </div>
    </div>
  );
}
