/**
 * v2.21.0 送达估算：把一票包裹的物流按「入仓 · 打包交航 · 国际运输 · 清关 · 国内派送」分段。
 *
 * 物流是自由文字，没有分段标记。这里按两样东西找分界：
 *  1. 运输段（package_legs）：第 1 段结束 = 到仓；第 2 段起的第一条 = 离开转运仓。
 *  2. 关键词：入库 / 到仓、出库 / 航班、派送；清关到了哪由 packageLight.ts 的 customsState 判断，和状态灯一样。
 * 找不到的分界就留空，那一段不计入统计（宁可少算，不硬猜）。
 */

import { customsState, inCustoms, packagePhase } from "../../shared/domain/packageLight.ts";

export type SegmentKey = "inbound" | "handover" | "international" | "customs" | "domestic";

export const SEGMENTS: { key: SegmentKey; label: string }[] = [
  { key: "inbound", label: "入仓" },
  { key: "handover", label: "打包交航" },
  { key: "international", label: "国际运输" },
  { key: "customs", label: "清关" },
  { key: "domestic", label: "国内派送" },
];

/** 运单详情上的三大段。 */
export type PhaseKey = "warehouse" | "intl" | "domestic";

export const PHASES: { key: PhaseKey; label: string; segments: SegmentKey[] }[] = [
  { key: "warehouse", label: "入仓", segments: ["inbound", "handover"] },
  { key: "intl", label: "国际与清关", segments: ["international", "customs"] },
  { key: "domestic", label: "国内派送", segments: ["domestic"] },
];

export type TrackEvent = { at: number; summary: string; legSeq?: number | null };

export const WAREHOUSE_IN_RE =
  /入库|入仓|到仓|仓库已?签收|仓库已?收货|转运仓.{0,6}(签收|收货|到达)|到达.{0,6}(转运)?仓库|arrived at (the )?warehouse|warehouse received|received (at|by) (the )?warehouse|checked in at warehouse/i;
export const DEPART_RE =
  /出库|打包完成|已打包|交航|航班|起飞|装机|已发往.{0,8}(中国|国内)|国际.{0,4}(发出|运输|转运)|departed (the )?(warehouse|origin|country)|export|flight|depart(ed)? from (origin|warehouse)/i;
const DOMESTIC_RE = /派送|派件|投递|快递员|快递小哥|out for delivery|with courier|驿站|代收点/i;

export type Milestones = {
  start: number | null;
  warehouseIn: number | null;
  depart: number | null;
  customsStart: number | null;
  customsDone: number | null;
  end: number | null;
};

const firstAfter = (evs: TrackEvent[], is: (summary: string) => boolean, after: number | null) =>
  evs.find((e) => (after == null || e.at >= after) && is(e.summary))?.at ?? null;

const arrives = (s: string) => WAREHOUSE_IN_RE.test(s);
const departs = (s: string) => DEPART_RE.test(s);
/** 国内派送。「清关完成后将安排派送」还在清关，不算 */
export const delivering = (s: string) => DOMESTIC_RE.test(s) && !inCustoms(s);
/** 到了国内这一段：派送，或者状态灯算国内派送的（交给国内快递、到营业点） */
const atHome = (s: string) => delivering(s) || packagePhase({ stage: "in_transit", latest: s }) === "domestic";

/** 找各分界的时间（毫秒）；找不到 null。`delivered` 时最后一条算送达。 */
export function findMilestones(input: TrackEvent[], opts: { delivered: boolean }): Milestones {
  const evs = [...input].filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  if (!evs.length) return { start: null, warehouseIn: null, depart: null, customsStart: null, customsDone: null, end: null };
  const start = evs[0]!.at;
  const end = opts.delivered ? evs[evs.length - 1]!.at : null;
  const legs = new Set(evs.map((e) => e.legSeq).filter((s): s is number => typeof s === "number"));
  const multiLeg = legs.size > 1;

  // 到仓：关键词优先；有多段时第 1 段最后一条也算。
  let warehouseIn = firstAfter(evs, arrives, null);
  if (warehouseIn == null && multiLeg) {
    const leg1 = evs.filter((e) => e.legSeq === 1);
    if (leg1.length) warehouseIn = leg1[leg1.length - 1]!.at;
  }
  // 离开转运仓：到仓之后的出库 / 航班；多段时第 2 段的第一条也算。
  let depart = warehouseIn != null ? firstAfter(evs, (s) => departs(s) && !arrives(s), warehouseIn + 1) : null;
  if (depart == null && multiLeg) {
    const later = evs.find((e) => (e.legSeq ?? 0) >= 2 && (warehouseIn == null || e.at > warehouseIn));
    if (later) depart = later.at;
  }
  if (depart == null && warehouseIn == null) depart = firstAfter(evs, departs, null);
  const afterDepart = depart ?? warehouseIn ?? start;
  const customsStart = firstAfter(evs, (s) => customsState(s) != null, afterDepart);
  let customsDone: number | null = null;
  if (customsStart != null) {
    const since = evs.filter((e) => e.at >= customsStart);
    const last = (is: (summary: string) => boolean) => since.findLastIndex((e) => is(e.summary));
    const done = last((s) => customsState(s, true) === "done");
    const held = last(inCustoms);
    // 放行后又被拦下：还没签收、也没到国内的，最后一次提到清关是「还在清关」，就不算结束
    const again = !opts.delivered && held > done && held > last(atHome);
    if (!again) customsDone = done >= 0 ? since[done]!.at : firstAfter(evs, delivering, customsStart + 1);
  }
  const clip = (t: number | null) => (t != null && end != null && t > end ? end : t);
  return { start, warehouseIn: clip(warehouseIn), depart: clip(depart), customsStart: clip(customsStart), customsDone: clip(customsDone), end };
}

const DAY = 86_400_000;
const span = (a: number | null, b: number | null) => (a != null && b != null && b >= a ? (b - a) / DAY : null);

/** 各段用了几天（小数）；分界缺了的段不给。 */
export function segmentDays(m: Milestones): Partial<Record<SegmentKey, number>> {
  const out: Partial<Record<SegmentKey, number>> = {};
  const set = (k: SegmentKey, v: number | null) => {
    if (v != null) out[k] = v;
  };
  set("inbound", span(m.start, m.warehouseIn));
  set("handover", span(m.warehouseIn, m.depart));
  set("international", span(m.depart, m.customsStart ?? m.customsDone));
  set("customs", span(m.customsStart, m.customsDone));
  set("domestic", span(m.customsDone, m.end));
  return out;
}

/** 在途包裹现在走到哪一大段了（按已找到的分界）。 */
export function currentPhase(m: Milestones): PhaseKey {
  if (m.customsDone != null) return "domestic";
  if (m.depart != null || m.customsStart != null) return "intl";
  return "warehouse";
}
