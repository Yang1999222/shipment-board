import { combineLights, type LightColor, type PackageLight } from "../../shared/domain/packageLight.ts";
import { GLOBE_TONE } from "../domain/globe.ts";
import { placeByKey } from "../domain/places.ts";
import { overviewPath, type MapRow } from "./transitMapApi.ts";

/*
 * v2.60.2 全部包裹的画法：很多包裹走同一条线（同起运地、同目的地）。同一条线叠画 n 遍（透明度 a）
 * 和画一遍、透明度 1-(1-a)^n 看起来一样，所以每条不同的线只算一次、画一次；光点同理。
 * 哪些线、各几票只跟包裹列表和选中的那票有关，和镜头无关，算一次留着（OverviewPlan）。
 * 以前 5000 单（3900 票在途）每帧都要逐票算、画几千条弧线和带模糊的光点，地球只有 2 帧/秒。
 */
export type GeoPt = { lat: number; lon: number };
export type PlanSeg = { a: GeoPt; b: GeoPt; color: string; width: number; alpha: number; dashed: boolean; n: number; pts: [number, number][] };
export type PlanFlow = { segs: PlanSeg[]; color: string; alpha: number; n: number };
export type OverviewPlan = { list: MapRow[]; sel: string | null; segs: PlanSeg[]; lines: { row: MapRow; segs: PlanSeg[] }[]; flows: PlanFlow[]; /** 每个当前位置的标记是什么颜色：几票里最急的 */ tones: Map<string, LightColor> };

export function buildOverviewPlan(list: MapRow[], sel: string | null): OverviewPlan {
  const ordered = sel ? [...list.filter((r) => r.packageId !== sel), ...list.filter((r) => r.packageId === sel)] : list;
  const segs = new Map<string, PlanSeg>();
  const segOf = (a: GeoPt, b: GeoPt, color: string, width: number, alpha: number, dashed: boolean) => {
    const k = `${a.lat},${a.lon}>${b.lat},${b.lon}|${color}|${width}|${alpha}|${dashed ? 1 : 0}`;
    let x = segs.get(k);
    if (!x) segs.set(k, (x = { a, b, color, width, alpha, dashed, n: 0, pts: [] }));
    x.n++;
    return x;
  };
  const flows = new Map<string, PlanFlow>();
  const lines: OverviewPlan["lines"] = [];
  for (const r of ordered) {
    const path = overviewPath(r);
    const isSel = r.packageId === sel;
    const alpha = sel && !isSel ? 0.25 : 0.9;
    const width = isSel ? 3.2 : 2;
    const color = GLOBE_TONE[r.light.color];
    const walked: PlanSeg[] = [];
    for (let i = 1; i < path.done.length; i++) walked.push(segOf(path.done[i - 1]!, path.done[i]!, color, width, alpha, false));
    const all = [...walked];
    const from = path.done[path.done.length - 1];
    if (from && path.dest) all.push(segOf(from, path.dest, color, width, alpha, true));
    lines.push({ row: r, segs: all });
    if (walked.length && (!sel || isSel)) {
      const fa = isSel ? 1 : 0.8;
      const fk = `${walked.map((x) => `${x.a.lat},${x.a.lon}>${x.b.lat},${x.b.lon}`).join(";")}|${color}|${fa}`;
      const f = flows.get(fk);
      if (f) f.n++;
      else flows.set(fk, { segs: walked, color, alpha: fa, n: 1 });
    }
  }
  // 光点只给走的票最多的 MAX_FLOWS 条线（选中那票的线排最前，一定有）；线本身全画
  const flowList = [...flows.values()].sort((a, b) => b.alpha - a.alpha || b.n - a.n).slice(0, MAX_FLOWS);
  const at = new Map<string, PackageLight[]>();
  for (const r of list) {
    const p = placeByKey(r.current);
    if (!p) continue;
    const g = at.get(p.key);
    if (g) g.push(r.light);
    else at.set(p.key, [r.light]);
  }
  const tones = new Map([...at].map(([key, lights]) => [key, combineLights(lights).color] as const));
  return { list, sel, segs: [...segs.values()], lines, flows: flowList, tones };
}

/** 全部包裹时最多给几条线画流动光点 */
export const MAX_FLOWS = 240;

