import { staleText } from "../../shared/domain/packageLight.ts";
import { STALE_WATCH_MS } from "./staleWatch.ts";
import type { Shipment } from "../types.ts";
import { isShipmentDone } from "./shipmentDone.ts";
import { shipmentPhase, shipmentStaleHours } from "./shipmentLight.ts";

/** One shared collator: localeCompare(x, "zh") builds a new one per call (v2.2.1). */
const ZH = new Intl.Collator("zh");

export type TrackWatchKind = "stale" | "no_events" | "no_tracking";

export type TrackWatchItem = {
  pageId: string;
  name: string;
  platform: string;
  carrier: string;
  trackingNo: string;
  status: string;
  kind: TrackWatchKind;
  reason: string;
  /** Whole quiet days since last logistics event; null when unknown. */
  quietDays: number | null;
  eventAt: string;
  serverPackageId?: string;
  serverOrderId?: string;
};

export type TrackWatchReport = {
  generatedAtMs: number;
  staleAfterMs: number;
  totalActive: number;
  okCount: number;
  counts: Record<TrackWatchKind, number>;
  items: TrackWatchItem[];
};

const KIND_ORDER: Record<TrackWatchKind, number> = {
  no_tracking: 0,
  no_events: 1,
  stale: 2,
};

function eventMs(iso: string): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function isTerminal(s: Shipment): boolean {
  return isShipmentDone(s);
}

function isWarehouseHold(s: Shipment): boolean {
  return shipmentPhase(s) === "at_warehouse";
}

const minuteOf = (ms: number) => Math.floor(ms / 60_000);
const reportCache = new WeakMap<Shipment[], { at: number; report: TrackWatchReport }>();

/**
 * Same report for the same shipments array: the sidebar count, 主界面 and
 * 物流动态检测 all ask for it after each refresh. Kept within the same clock minute
 * (not "60 s since it was made"), so everyone who asks in one minute gets the same numbers.
 */
export function trackWatchReportFor(shipments: Shipment[], nowMs = Date.now()): TrackWatchReport {
  const hit = reportCache.get(shipments);
  if (hit && minuteOf(hit.at) === minuteOf(nowMs)) return hit.report;
  const report = buildTrackWatchReport(shipments, nowMs);
  reportCache.set(shipments, { at: nowMs, report });
  return report;
}

/**
 * Build a logistics-dynamics detection report for active packages.
 * Warehouse holds are excluded from stale escalation (same rule as withStaleWatch).
 */
export function buildTrackWatchReport(
  shipments: Shipment[],
  nowMs = Date.now(),
  staleAfterMs = STALE_WATCH_MS,
): TrackWatchReport {
  const counts: Record<TrackWatchKind, number> = {
    stale: 0,
    no_events: 0,
    no_tracking: 0,
  };
  const items: TrackWatchItem[] = [];
  let totalActive = 0;
  let okCount = 0;

  for (const s of shipments) {
    if (isTerminal(s)) continue;
    totalActive += 1;

    const trackingNo = String(s.trackingNo || "").trim();
    const pageId = s.pageId || s.id;
    const base = {
      pageId,
      name: s.name || s.item || pageId,
      platform: s.platform || "—",
      carrier: s.carrier || "—",
      trackingNo,
      status: String(s.status || ""),
      eventAt: s.eventAt || "",
      serverPackageId: s.serverPackageId,
      serverOrderId: s.serverOrderId,
    };

    if (!trackingNo) {
      counts.no_tracking += 1;
      items.push({
        ...base,
        kind: "no_tracking",
        reason: "缺少运单号，无法自动查件",
        quietDays: null,
      });
      continue;
    }

    const quietHours = shipmentStaleHours(s, nowMs, staleAfterMs);
    // 换了新单号 48 小时还没有一条轨迹的，算停更
    if (!eventMs(s.eventAt) && quietHours == null) {
      counts.no_events += 1;
      items.push({
        ...base,
        kind: "no_events",
        reason: "已有运单号，但还没有任何物流动态节点",
        quietDays: null,
      });
      continue;
    }

    if (isWarehouseHold(s)) {
      okCount += 1;
      continue;
    }

    if (quietHours != null) {
      const quietDays = Math.max(1, Math.floor(quietHours / 24));
      counts.stale += 1;
      items.push({
        ...base,
        kind: "stale",
        // 日历事项、全局搜索里的字，和灯旁边的一样
        reason: staleText(quietHours),
        quietDays,
      });
      continue;
    }

    okCount += 1;
  }

  items.sort((a, b) => {
    const ko = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (ko !== 0) return ko;
    const da = a.quietDays ?? -1;
    const db = b.quietDays ?? -1;
    if (db !== da) return db - da;
    return ZH.compare(a.name, b.name);
  });

  return {
    generatedAtMs: nowMs,
    staleAfterMs,
    totalActive,
    okCount,
    counts,
    items,
  };
}

export function trackWatchKindLabel(kind: TrackWatchKind): string {
  switch (kind) {
    case "stale":
      return "轨迹停更";
    case "no_events":
      return "尚无轨迹";
    case "no_tracking":
      return "单号待回传";
  }
}

export function summarizeTrackWatch(report: TrackWatchReport): string {
  const issues = report.items.length;
  if (!report.totalActive) return "当前没有在途包裹需要检测";
  if (!issues) {
    const hours = Math.max(1, Math.round(report.staleAfterMs / 3_600_000));
    return `在途 ${report.totalActive} 票，物流动态均正常（停更阈值 ${hours} 小时）`;
  }
  return `在途 ${report.totalActive} 票 · 需关注 ${issues}（单号待回传 ${report.counts.no_tracking} / 尚无轨迹 ${report.counts.no_events} / 轨迹停更 ${report.counts.stale}）`;
}
