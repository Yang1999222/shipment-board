/**
 * 运单详情里灯放哪儿（docs/REQUIREMENTS_ARCHITECTURE_v3.md §2.2.1）：时间线的最新一条、
 * 顶上单独的「现在」一行、每一个运输段。亮什么颜色在 shared/domain/packageLight.ts，这里只管位置和字。
 */
import type { PackageLight } from "../../shared/domain/packageLight.ts";
import type { Shipment } from "../types.ts";
import { mdTime, shanghaiParts, toMs, type TimelineRow } from "./detailTimes.ts";
import { enrichShipmentWithOrderDetail, type ApiOrderDetail, type ApiTimelineEvent } from "./orderTimeline.ts";
import { minuteInYear } from "./shanghaiTime.ts";

const DAY = 86_400_000;

/**
 * 读到订单详情后：这个包裹自己的轨迹，和（它还没轨迹时）整张订单的记录，分开给。
 * enrich 在包裹没轨迹时会拿订单的记录顶上，这里把轨迹和最新动态换回包裹自己的。
 */
export function splitDetail(
  shipment: Shipment,
  detail: ApiOrderDetail | null | undefined,
): { display: Shipment; events: ApiTimelineEvent[]; orderEvents: ApiTimelineEvent[] } {
  const next = enrichShipmentWithOrderDetail(shipment, detail);
  const events = detail?.packageEvents?.find((g) => g.packageId === shipment.serverPackageId)?.events ?? [];
  if (events.length) return { display: next, events, orderEvents: [] };
  return { display: { ...next, steps: shipment.steps, latest: shipment.latest }, events, orderEvents: detail?.timeline ?? [] };
}

/** 详情接口不带、只有清单那一行才有的 */
const FROM_ROW = ["eta", "etaAt", "carrier", "carrierName", "trackingNo", "tagIds", "tags", "categoryId", "category"] as const;

/**
 * 详情页显示的单：读到的详情 + 清单里最新的那一行。
 * 详情只在状态、轨迹、版本号变了才重读；单改承运商、标签、分类时不重读，这几项照清单的，不停在打开时的样子（v3.18.1）。
 * 预计日期是到手还是到仓，要等转运信息读到才知道，可能比详情晚：也用清单里的。
 */
export function withNewestRow(loaded: Shipment | null, row: Shipment | null): Shipment | null {
  if (!loaded || !row || loaded.pageId !== row.pageId) return loaded;
  const out: Shipment = { ...loaded };
  for (const key of FROM_ROW) Object.assign(out, { [key]: row[key] });
  return out;
}

/**
 * latest = 最新那条（服务端标的：只认现在这个单号的，比现在晚的不算）；lit = 灯挂在哪条上。
 * 没有轨迹、或者新单号还没查到（最新那条还是上一个单号的），lit 是 null：灯放顶上「现在」一行。
 */
export function timelineLight(
  rows: readonly Pick<TimelineRow, "key" | "ms" | "latest">[],
  trackingSince: string | null | undefined,
): { latest: string | null; lit: string | null } {
  const row = rows.find((r) => r.ms !== null && r.latest);
  if (!row) return { latest: null, lit: null };
  return { latest: row.key, lit: (toMs(trackingSince) ?? 0) > row.ms! ? null : row.key };
}

/** 「今天 21:00」「昨天 21:00」「12-22 20:00」（北京时间） */
function whenText(ms: number, nowMs: number): string {
  const at = shanghaiParts(ms);
  if (at.day === shanghaiParts(nowMs).day) return `今天 ${at.time}`;
  if (at.day === shanghaiParts(nowMs - DAY).day) return `昨天 ${at.time}`;
  return minuteInYear(ms, nowMs);
}

/** 「现在」那一行下面的小字：为什么没有这个包裹的最新轨迹。 */
export function nowNote(s: Pick<Shipment, "trackingNo" | "trackingSince" | "eventAt">, light: PackageLight, nowMs: number): string {
  const no = String(s.trackingNo || "").trim();
  if (!no) return "还没填单号，没有轨迹";
  const since = toMs(s.trackingSince);
  const last = toMs(s.eventAt);
  if (since !== null && since > (last ?? 0)) return `新单号 ${no}，${whenText(since, nowMs)} 换的，还没查到轨迹`;
  if (last !== null) return `单号 ${no}，最后轨迹 ${mdTime(s.eventAt)}`;
  return `单号 ${no}，${light.phase === "delivered" || light.phase === "cancelled" ? "没有轨迹" : "还没查到轨迹"}`;
}

/** 运输段：最后一段跟包裹一样，前面走完的绿、取消的空心。「已入仓」只留给还在仓里的。 */
export function legState(stage: string, last: boolean, pkg: PackageLight): { light: Pick<PackageLight, "color" | "title">; text: string; stale: boolean } {
  if (last) return { light: pkg, text: pkg.text, stale: pkg.staleHours != null };
  const text = stage === "cancelled" ? "已取消" : stage === "delivered" ? "已签收" : "已交接";
  return { light: { color: stage === "cancelled" ? "none" : "green", title: text }, text, stale: false };
}
