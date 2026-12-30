/**
 * v2.46.0 运单详情「当前焦点状态」卡（Stitch v1.7.1 `_74`）的判断：现在卡在哪、和同口岸比快慢、下一步做什么。
 * 纯函数：服务端用 `customsWindow` 攒口岸清关样本，前端用 `detailFocus` 写那一句话。
 */
import { delivering, findMilestones } from "./segments.ts";
import { eventPlace, type Place } from "./places.ts";
import { NEEDS_BY_TRACK } from "../../shared/domain/needsAction.ts";
import { waitingFor } from "../../shared/domain/needsTrack.ts";
import { customsState, FUTURE_GRACE_MS, owes, PHASE_LABEL, STALE_AFTER_MS, type PackagePhase, type TrackNeed } from "../../shared/domain/packageLight.ts";

const HOUR = 3_600_000;
/** 停更这么久就建议联系承运商（和看板的「停更」高亮 48 小时分开：再多等一天） */
export const CONTACT_QUIET_HOURS = 72;
/** 每个口岸取最近这么多票算中位数 */
export const PORT_RECENT = 30;
/** 少于这么多票不给中位数 */
export const PORT_MIN_SAMPLES = 5;

export type FocusEvent = { at: number; summary: string; raw?: string | null; legSeq?: number | null };

/** 寄去国外转运仓的：仓库在哪个国家（代码），哪天到的（那天最后一刻，毫秒；没到 null）。到仓以前的清关在那边，以后的在国内。 */
export type WarehouseTrip = { country: string; until: number | null };

export type CustomsWindow = {
  start: number;
  /** 放行时间；还没放行 null */
  done: number | null;
  /** 在哪个口岸清关（认不出 null） */
  port: Place | null;
};

const sorted = (evs: FocusEvent[]) => [...evs].filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);

/**
 * 清关从哪条开始、哪条放行、在哪个口岸。没进过清关 null。
 *
 * 口岸取清关期间第一条认得出地名的物流，没有就取清关前最后一条（通常是到港那条）。
 * 进口清关在目的地那头，所以只认内地的地名，起飞、中转的地方都不算。
 * 寄去国外转运仓的（trip）也认仓库所在的国家，但要看得出是从别国寄过去的；从那个国家寄出来的，是从仓库往国内走。
 * 派送那条写的是收件的城市，不是口岸。
 */
export function customsWindow(input: FocusEvent[], opts: { delivered: boolean; trip?: WarehouseTrip | null }): CustomsWindow | null {
  const evs = sorted(input);
  const m = findMilestones(evs, opts);
  const start = m.customsStart;
  if (start == null) return null;
  // 放行 = 明确的放行字样，没有就拿清关后第一条派送（findMilestones 的规则）
  const done = m.customsDone;
  const before = evs.filter((e) => e.at < start);
  const during = evs.filter((e) => e.at >= start && e.at <= (done ?? Infinity));
  const placeOf = (e: FocusEvent) => eventPlace(e.summary, e.raw);
  const { trip } = opts;
  let warehouse: string | null = null;
  if (trip && m.warehouseIn == null && start <= (trip.until ?? Infinity)) {
    const from = before.map(placeOf).find((p) => p != null)?.country;
    if (from && from !== trip.country) warehouse = trip.country;
  }
  const portAt = (e: FocusEvent) => {
    const place = placeOf(e);
    if (place?.country !== "CN" && place?.country !== warehouse) return null;
    return delivering(e.summary) && customsState(e.summary, true) !== "done" ? null : place;
  };
  for (const e of [...during, ...before.reverse()]) {
    const port = portAt(e);
    if (port) return { start, done, port };
  }
  return { start, done, port: null };
}

export type PortSample = { port: string; label: string; doneAt: number; hours: number };
export type PortStat = { key: string; label: string; n: number; p50Hours: number; p75Hours: number };

const quantile = (s: number[], q: number) => {
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
};

/** 每个口岸最近 30 票（按放行时间）清关用了多久的中位数和 75 分位；不到 5 票的不给。 */
export function portStatsFrom(samples: PortSample[], recent = PORT_RECENT, min = PORT_MIN_SAMPLES): Record<string, PortStat> {
  const by = new Map<string, PortSample[]>();
  for (const s of samples) {
    if (!(s.hours >= 0) || s.hours > 60 * 24) continue;
    const arr = by.get(s.port) || [];
    arr.push(s);
    by.set(s.port, arr);
  }
  const out: Record<string, PortStat> = {};
  for (const [key, arr] of by) {
    const latest = arr.sort((a, b) => b.doneAt - a.doneAt).slice(0, recent);
    if (latest.length < min) continue;
    const hours = latest.map((s) => s.hours).sort((a, b) => a - b);
    out[key] = { key, label: latest[0]!.label, n: latest.length, p50Hours: Math.round(quantile(hours, 0.5)), p75Hours: Math.round(quantile(hours, 0.75)) };
  }
  return out;
}

/** 「5 小时」「36 小时」「2 天」「2.5 天」 */
export function durationZh(hours: number): string {
  if (hours < 1) return "不到 1 小时";
  if (hours < 48) return `${Math.round(hours)} 小时`;
  const d = Math.round((hours / 24) * 2) / 2;
  return `${Number.isInteger(d) ? d : d.toFixed(1)} 天`;
}

export type Focus = {
  kind: "customs" | "quiet" | "moving";
  /** 大字：「宁波进口清关处理中」 */
  headline: string;
  /** 一句话说明 */
  detail: string;
  /** stale = 停更（红，和状态灯一样）；warn = 没停更，但清关比平常久 */
  tone: "stale" | "warn" | "normal";
  /** needs = 轨迹明说了在等收件人办（交证件、去申报、去缴税）；contact = 建议联系承运商；wait = 再等等（hint 说通常多久） */
  next: { action: "needs"; needs: TrackNeed[]; hint: string } | { action: "contact" | "wait" | "none"; hint: string };
  /** 最新一条在哪 */
  place: Place | null;
  port: PortStat | null;
};

type FocusInput = {
  events: FocusEvent[];
  /** 包裹走到哪一步（和状态灯同一个判断） */
  phase: PackagePhase;
  /** 停更从哪一刻算起：最后一条轨迹和换上当前单号，取晚的；没单号 null，不算停更 */
  quietSince: number | null;
  nowMs: number;
  portStats: Record<string, PortStat> | null | undefined;
  /** 寄去国外转运仓的才有 */
  trip?: WarehouseTrip | null;
};

/** 现在卡在哪、下一步做什么。轨迹写着在等收件人办的，下一步就是去办，和首页「要你办的」一样。 */
export function detailFocus(input: FocusInput): Focus | null {
  const focus = focusOf(input);
  if (!focus) return null;
  const track = sorted(input.events).filter((e) => e.at <= input.nowMs + FUTURE_GRACE_MS).map((e) => ({ at: e.at, text: e.summary }));
  // 换了新单号、还没查到它的轨迹：前一个单号说的不算了
  const renumbered = (input.quietSince ?? 0) > track.at(-1)!.at;
  if (renumbered || input.phase === "awaiting_pickup") return focus;
  const needs = waitingFor(track).map((w) => w.need);
  if (needs.length) return { ...focus, next: { action: "needs", needs, hint: NEEDS_BY_TRACK } };
  // 没说谁去办的不催，也不叫人干等
  if (focus.next.action === "wait" && owes(track.at(-1)!.text)) return { ...focus, next: { action: "wait", hint: "轨迹提到申报或税费，没说要你去办，拿不准就问承运商" } };
  return focus;
}

/**
 * 当前焦点：
 * - 清关中：比同口岸近 30 票清关用时；超过 75 分位或停更 ≥ 72 小时 → 联系承运商，否则等放行。
 * - 不在清关、停更 ≥ 72 小时 → 联系承运商。
 * - 其他：正常走着。已入仓的在等合箱，多久没新轨迹都算正常。
 * 停更从 quietSince 算起（和状态灯一样）；比现在晚的轨迹不算最新。
 * 已签收、已取消，或一条物流都没有返回 null（不显示这张卡）。
 */
function focusOf(input: FocusInput): Focus | null {
  const { phase } = input;
  if (phase === "delivered" || phase === "cancelled") return null;
  const evs = sorted(input.events).filter((e) => e.at <= input.nowMs + FUTURE_GRACE_MS);
  const last = evs[evs.length - 1];
  if (!last) return null;
  const agoH = Math.max(0, (input.nowMs - last.at) / HOUR);
  const quietH = phase === "at_warehouse" || input.quietSince == null ? 0 : Math.max(0, (input.nowMs - input.quietSince) / HOUR);
  const stale = quietH * HOUR >= STALE_AFTER_MS;
  let place: Place | null = null;
  for (let i = evs.length - 1; i >= 0 && !place; i--) place = eventPlace(evs[i]!.summary, evs[i]!.raw);
  const quietText = `已停更 ${durationZh(quietH)}`;
  // 灯说在清关才说清关：以前的轨迹提过清关、后来没写「放行」就换了国内快递的，不算还在清关
  const cw = phase === "customs" ? customsWindow(evs, { delivered: false, trip: input.trip }) : null;

  if (cw && cw.done == null) {
    const usedH = Math.max(0, (input.nowMs - cw.start) / HOUR);
    const stat = cw.port ? input.portStats?.[cw.port.key] || null : null;
    const where = cw.port?.label || "";
    const parts: string[] = [stale ? `清关已 ${durationZh(usedH)}，${quietText}` : `清关已 ${durationZh(usedH)}`];
    let slow = quietH >= CONTACT_QUIET_HOURS;
    if (stat) {
      const median = durationZh(stat.p50Hours);
      if (usedH > stat.p50Hours) parts.push(`高于${stat.label}口岸近 ${stat.n} 票清关中位数（${median}）`);
      else parts.push(`${stat.label}口岸近 ${stat.n} 票清关中位数 ${median}`);
      if (usedH > stat.p75Hours) slow = true;
    } else parts.push(where ? `${where}口岸清关样本还不够，暂时没法比` : "认不出清关口岸，暂时没法和别的包裹比");
    const hint = slow
      ? "清关比平常久，可以问承运商是不是要补资料或交税"
      : stat
        ? `通常 ${durationZh(stat.p75Hours)} 内放行，再等等`
        : cw.port && cw.port.country !== "CN"
          ? "放行后会送去转运仓"
          : "放行后会转国内派送";
    return {
      kind: "customs",
      headline: `${where}进口清关处理中`,
      detail: `${parts.join("，")}。`,
      tone: stale ? "stale" : slow ? "warn" : "normal",
      next: { action: slow ? "contact" : "wait", hint },
      place: cw.port || place,
      port: stat,
    };
  }

  const head = place ? `${place.label} · ${PHASE_LABEL[phase]}` : PHASE_LABEL[phase];
  if (quietH >= CONTACT_QUIET_HOURS) {
    return {
      kind: "quiet",
      headline: head,
      detail: `${quietText}${place ? `，最后一条在${place.label}` : ""}。`,
      tone: "stale",
      next: { action: "contact", hint: "很久没有新轨迹，可以问承运商包裹现在在哪" },
      place,
      port: null,
    };
  }
  return {
    kind: "moving",
    headline: head,
    detail: agoH < 1 ? "刚有新轨迹。" : `最新轨迹在 ${durationZh(agoH)}前。`,
    tone: stale ? "stale" : "normal",
    next: { action: "none", hint: "" },
    place,
    port: null,
  };
}
