/**
 * 要人办的事，看包裹轨迹：还在等，还是已经办好了。
 * 说的是什么事、过没过清关，都用状态灯那一套（packageLight.ts），两边说法一样。
 */
import type { NeedKind } from "./needsAction.ts";
import { customsState, packagePhase, papersState, trackNeeds, type TrackNeed } from "./packageLight.ts";

/** 一条轨迹；at 是毫秒 */
export type TrackLine = { at: number; text: string };

/** 过了清关：放行了，或者已经在国内派送 */
const passed = (text: string, begun: boolean) => customsState(text, begun) === "done" || packagePhase({ stage: "in_transit", latest: text }) === "domestic";

/** 包裹退走了、销毁了：没什么可办的了。「逾期将退运」还没退，「资料已退回，请重新上传」退的不是包裹，都不算 */
const GONE = /(?:已|正在)[^，。；,;将]{0,6}(?:退运|退回(?:给|至|到)?(?:寄|发|原|卖|商|始)|销毁)|(?:快件|包裹|邮件|货[物件])(?:已|正在|被|已被)?(?:退运|退回|销毁)|退运中|(?<!\b(?:be|will|may) )\breturn(?:ed|ing)? to (?:the )?(?:sender|shipper)\b|(?<!\bbe )\bdestroyed\b/i;

/** 在等收件人办的一样：从哪一刻开始等、最近一次提是什么时候 */
export type Waiting = { need: TrackNeed; since: number; last: number };

/**
 * 轨迹（早的在前）明说了在等收件人办的：交证件、去申报、去缴税。
 * 后面写了已上传、已申报、已缴税的，那一样不算在等；放行、派送、退走了的，都不算。
 */
export function waitingFor(track: readonly TrackLine[]): Waiting[] {
  const out = new Map<TrackNeed, Waiting>();
  for (const l of track) {
    const { wait, done } = trackNeeds(l.text);
    for (const need of wait) out.set(need, { need, since: out.get(need)?.since ?? l.at, last: l.at });
    for (const need of done) out.delete(need);
    if (out.size && (GONE.test(l.text) || (!wait.length && passed(l.text, true)))) out.clear();
  }
  return [...out.values()];
}

/**
 * 来信之后，哪一条轨迹说明这封信要的事已经办好了；没有是 null。
 * 证件：上传了、验过了就算。付款凭证：要等放行、派送。税费：放行、签收后还会来催，轨迹看不出来，从不算。
 * otherLeg：信说的不一定是这一程（转运商的信，对上的是寄到仓库的那个包裹），派送、签收说明不了，只认证件和放行。
 */
export function doneByTrack(needs: readonly NeedKind[], pkg: { track: readonly TrackLine[]; delivered: boolean }, after: number, otherLeg = false): TrackLine | null {
  if (needs.includes("tax")) return null;
  let begun = false;
  for (const l of pkg.track) {
    const customs = customsState(l.text, begun);
    begun ||= customs !== null;
    if (l.at <= after) continue;
    if (!needs.includes("proof") && papersState(l.text) === "done") return l;
    if (customs === "done" || (!otherLeg && passed(l.text, begun))) return l;
  }
  const last = pkg.track.at(-1);
  return pkg.delivered && !otherLeg && last && last.at > after ? last : null;
}
