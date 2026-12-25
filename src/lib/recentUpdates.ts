import type { BoardViewId } from "./boardNav.ts";
import type { Shipment, Tone } from "../types.ts";
import { dateTimeFormat } from "./intlCache.ts";
import { isStaleShipment, shipmentPhase } from "./shipmentLight.ts";

export type RecentUpdateCta =
  | { kind: "shipment"; label: "查看运单" }
  | { kind: "view"; view: BoardViewId; label: "查看检测" | "去核实" | "查看清单" };

export type RecentUpdateItem = {
  id: string;
  pageId: string;
  name: string;
  platform: string;
  latest: string;
  eventAt: string;
  status: string;
  tone: Tone;
  filterTag?: string;
  trackingNo?: string;
  /** v2.67.0 服务端订单 id：取商品主图当行首缩略图。 */
  serverOrderId?: string;
  /** Short title for the event row (falls back to latest). */
  title?: string;
  cta: RecentUpdateCta;
  /** 这一条说的包裹：灯、停更每分钟照它重算 */
  shipment: Shipment;
};

export type RecentUpdateDayGroup = {
  key: string;
  label: string;
  items: RecentUpdateItem[];
};

function eventMs(iso: string): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

// Built once (v2.2.1): these run per row, and the cache lookup in
// dateTimeFormat stringifies the options on every call.
let DAY_KEY: Intl.DateTimeFormat | null = null;
let CLOCK: Intl.DateTimeFormat | null = null;
let ZH: Intl.Collator | null = null;

function shanghaiDayKey(ms: number): string {
  DAY_KEY ??= dateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return DAY_KEY.format(new Date(ms));
}

/** Clock for event rows (HH:mm, Asia/Shanghai). */
export function formatEventClock(iso: string): string {
  const ms = eventMs(iso);
  if (!ms) return "—";
  CLOCK ??= dateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return CLOCK.format(new Date(ms));
}

/** Pick CTA from status / tone — matches Stitch 查看运单 / 查看检测 / 去核实. */
export function pickRecentUpdateCta(s: Shipment, nowMs = Date.now()): RecentUpdateCta {
  const status = s.status || "";
  const latest = s.latest || "";
  if (status.includes("核实") || latest.includes("核实")) {
    return { kind: "view", view: "review", label: "去核实" };
  }
  if (
    isStaleShipment(s, nowMs) ||
    s.tone === "warning" ||
    s.tone === "danger" ||
    /停更|滞留|异常|超时/.test(latest) ||
    /停更|滞留|异常/.test(status)
  ) {
    return { kind: "view", view: "trackWatch", label: "查看检测" };
  }
  if (s.filterTag === "done" || /签收|已入仓|入库/.test(status + latest)) {
    return { kind: "view", view: "ledger", label: "查看清单" };
  }
  return { kind: "shipment", label: "查看运单" };
}

function tailTag(trackingNo: string | undefined): string {
  const raw = (trackingNo || "").trim();
  if (raw.length < 4) return "";
  return `尾号 ${raw.slice(-4)}`;
}

/** Newest logistics updates for the homepage「最近更新」zone. */
export function pickRecentUpdates(
  shipments: Shipment[],
  limit = 8,
  nowMs = Date.now(),
): RecentUpdateItem[] {
  const n = Math.max(0, limit);
  if (n === 0) return [];
  // Parse each date once (the comparator used to parse two per comparison,
  // ~130k parses at 5000 orders) and share one zh collator (v2.2.1).
  const zh = (ZH ??= new Intl.Collator("zh"));
  return shipments
    .filter((s) => Boolean(s.latest?.trim() || s.eventAt))
    .map((s) => ({ s, ms: eventMs(s.eventAt) }))
    .sort((a, b) => b.ms - a.ms || zh.compare(b.s.latest || "", a.s.latest || ""))
    .slice(0, n)
    .map(({ s }) => recentUpdateItem(s, nowMs));
}

/** 一条动态：标题和按钮照「现在」算，过了 48 小时自己变成停更。 */
export function recentUpdateItem(s: Shipment, nowMs: number): RecentUpdateItem {
  return {
    id: s.id,
    pageId: s.pageId || s.id,
    name: s.name,
    platform: s.platform,
    latest: s.latest || "—",
    eventAt: s.eventAt,
    status: s.status,
    tone: s.tone,
    filterTag: s.filterTag,
    trackingNo: s.trackingNo,
    serverOrderId: s.serverOrderId,
    title: recentEventTitle(s, nowMs),
    cta: pickRecentUpdateCta(s, nowMs),
    shipment: s,
  };
}

/** Stitch _8 headline per event type (falls back to latest / status). */
export function recentEventTitle(s: Shipment, nowMs = Date.now()): string {
  const latest = String(s.latest || "").trim();
  const status = String(s.status || "").trim();
  const blob = `${latest} ${status}`;
  if (/(?<!国内.*?)国内.*(?<!待)核实|单号已核实|已采用|(?<!待)回传/.test(latest)) {
    return "国内段单号已核实";
  }
  if (isStaleShipment(s, nowMs) && shipmentPhase(s) === "customs") {
    return "检测到清关轨迹停更超过 48 小时";
  }
  if (/核实|运费|对账/.test(latest)) {
    return "转运对账表导入产生待核实运费";
  }
  if (/入库|称重|入仓/.test(blob)) {
    return "转运仓入库称重已确认";
  }
  if (/派送|揽收|顺丰/.test(blob)) {
    return "进入国内派送阶段";
  }
  return latest || status || "物流更新";
}

/** Group updates into 今天 / 昨天 / 日期 buckets (Asia/Shanghai). */
export function groupRecentUpdatesByDay(
  items: RecentUpdateItem[],
  nowMs = Date.now(),
): RecentUpdateDayGroup[] {
  const todayKey = shanghaiDayKey(nowMs);
  const yesterdayKey = shanghaiDayKey(nowMs - 86400_000);
  const buckets = new Map<string, RecentUpdateItem[]>();
  for (const item of items) {
    const ms = eventMs(item.eventAt) || nowMs;
    const key = shanghaiDayKey(ms);
    const list = buckets.get(key);
    if (list) list.push(item);
    else buckets.set(key, [item]);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([key, groupItems]) => {
      let label = key;
      if (key === todayKey) label = `今天 · ${key}`;
      else if (key === yesterdayKey) label = `昨天 · ${key}`;
      return {
        key,
        label,
        items: groupItems,
      };
    });
}

export function recentUpdateTailTag(item: RecentUpdateItem): string {
  return tailTag(item.trackingNo);
}

/** Relative time label; prefers Asia/Shanghai wall clock for absolute fallback. */
export function formatRelativeEventAt(
  iso: string,
  nowMs = Date.now(),
): string {
  const ms = eventMs(iso);
  if (!ms) return "时间未知";
  const delta = nowMs - ms;
  if (delta < 0) {
    return dateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  }
  const mins = Math.floor(delta / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return dateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}
