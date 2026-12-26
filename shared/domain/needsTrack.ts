/**
 * 证件这件事，看包裹轨迹：还在等，还是已经办好了。
 * 说的是不是证件、过没过清关，都用状态灯那一套（packageLight.ts），两边说法一样。
 */
import type { NeedKind } from "./needsAction.ts";
import { customsState, packagePhase, papersState } from "./packageLight.ts";

/** 一条轨迹；at 是毫秒 */
export type TrackLine = { at: number; text: string };

/** 过了清关：放行了，或者已经在国内派送 */
const passed = (text: string, begun: boolean) => customsState(text, begun) === "done" || packagePhase({ stage: "in_transit", latest: text }) === "domestic";

/**
 * 轨迹（早的在前）写着在等收件人的证件：从哪一刻开始等、最近一次提是什么时候。
 * 后面写了已上传、已验证、放行、派送的，不算在等。
 */
export function waitingPapers(track: readonly TrackLine[]): { since: number; last: number } | null {
  let wait = null as { since: number; last: number } | null;
  for (const l of track) {
    const papers = papersState(l.text);
    if (papers === "wait") wait = { since: wait?.since ?? l.at, last: l.at };
    else if (wait && (papers === "done" || passed(l.text, true))) wait = null;
  }
  return wait;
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
