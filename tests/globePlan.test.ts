/** v2.60.2 运输地图 3D 地球：同一条线合并画、光点上限、累计长度取点。编造的数据。 */
import { describe, expect, it } from "vitest";
import { cumLengths, pointAlong, pointAlongCum } from "../src/domain/globe.ts";
import { packageLight } from "../shared/domain/packageLight.ts";
import { GLOBE_TONE } from "../src/domain/globe.ts";
import { buildOverviewPlan, MAX_FLOWS } from "../src/lib/globePlan.ts";
import type { MapRow } from "../src/lib/transitMapApi.ts";

const NOW = Date.parse("2026-12-25T04:00:00Z");
const light = (hoursAgo: number, latest = "离开转运中心") =>
  packageLight({ stage: "in_transit", trackingNo: "DEMO0001", latest, lastEventAt: new Date(NOW - hoursAgo * 3_600_000).toISOString() }, NOW);

const row = (id: string, origin: string, current: string, dest: string | null, extra: Partial<MapRow> = {}): MapRow =>
  ({ packageId: id, origin, current, dest, nodes: [], phase: "intl", stale: false, light: light(5), name: `Acme ${id}`, tail: "7890", pageId: null, ...extra }) as unknown as MapRow;

describe("运输地图 · 同一条线只画一次", () => {
  it("同起运地、同当前位置、同目的地的票合成一条线，记票数；不同的分开", () => {
    const rows = [
      row("a", "losangeles", "anchorage", "shanghai"),
      row("b", "losangeles", "anchorage", "shanghai"),
      row("c", "losangeles", "anchorage", "shanghai"),
      row("d", "tokyo", "tokyo", "beijing"),
    ];
    const plan = buildOverviewPlan(rows, null);
    const solid = plan.segs.filter((s) => !s.dashed);
    const dashed = plan.segs.filter((s) => s.dashed);
    expect(solid.map((s) => s.n)).toEqual([3]); // 洛杉矶 → 安克雷奇
    expect(dashed.map((s) => s.n).sort()).toEqual([1, 3]); // 安克雷奇 → 上海 ×3、东京 → 北京 ×1
    expect(plan.lines).toHaveLength(4); // 每票仍有自己的点选区域
    expect(plan.lines[0]!.segs[0]).toBe(plan.lines[1]!.segs[0]);
    expect(plan.flows.map((f) => f.n)).toEqual([3]);
  });

  it("选中的那票单独一条（更粗、最后画），其他变淡；它的光点排最前", () => {
    const rows = [row("a", "losangeles", "anchorage", "shanghai"), row("b", "losangeles", "anchorage", "shanghai")];
    const plan = buildOverviewPlan(rows, "b");
    const solid = plan.segs.filter((s) => !s.dashed);
    expect(solid.map((s) => [s.width, s.alpha, s.n])).toEqual([
      [2, 0.25, 1],
      [3.2, 0.9, 1],
    ]);
    expect(plan.lines.at(-1)!.row.packageId).toBe("b");
    expect(plan.flows).toHaveLength(1);
    expect(plan.flows[0]!.alpha).toBe(1);
  });

  it("线用状态灯的颜色，停更的单独一条红的；同一个地方几票，标记照最急的", () => {
    const rows = [
      row("a", "losangeles", "anchorage", "shanghai"),
      row("b", "losangeles", "anchorage", "shanghai", { stale: true, light: light(72) }),
      row("c", "tokyo", "ningbo", "shanghai", { light: light(3, "进口清关处理中") }),
      row("d", "tokyo", "ningbo", "shanghai"),
    ];
    const plan = buildOverviewPlan(rows, null);
    const la = plan.segs.filter((s) => !s.dashed && s.n === 1).map((s) => s.color);
    expect(la).toContain(GLOBE_TONE.red);
    expect(la).toContain(GLOBE_TONE.blue);
    expect(la).toContain(GLOBE_TONE.yellow);
    expect(plan.tones.get("anchorage")).toBe("red");
    expect(plan.tones.get("ningbo")).toBe("yellow");
  });

  it("光点最多给票最多的那些线", () => {
    const origins = ["losangeles", "tokyo", "osaka", "newyork", "seoul", "delaware", "oregon"];
    const mids = ["anchorage", "hongkong", "narita", "chicago", "memphis", "honolulu", "seattle", "dallas", "miami", "atlanta"];
    const dests = ["shanghai", "beijing", "guangzhou", "shenzhen", "hangzhou"];
    const rows: MapRow[] = [];
    let i = 0;
    for (const o of origins) for (const m of mids) for (const d of dests) rows.push(row(`p${i++}`, o, m, d));
    rows.push(row("hot1", "losangeles", "anchorage", "shanghai"), row("hot2", "losangeles", "anchorage", "shanghai"));
    const plan = buildOverviewPlan(rows, null);
    expect(rows.length).toBe(352);
    expect(plan.flows.length).toBe(Math.min(MAX_FLOWS, 7 * 10));
    expect(plan.flows[0]!.n).toBe(7); // 洛杉矶 → 安克雷奇：5 + 2 票
  });
});

describe("累计长度取点", () => {
  it("和 pointAlong 结果一致", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let k = 0; k < 200; k++) {
      const pts: [number, number][] = Array.from({ length: 2 + Math.floor(rnd() * 30) }, () => [rnd() * 800, rnd() * 600]);
      if (k % 10 === 0) pts.push(pts.at(-1)!); // 有重复点
      const cum = cumLengths(pts);
      for (const t of [-0.2, 0, 0.13, 0.5, 0.77, 1, 1.4, rnd()]) {
        const a = pointAlong(pts, t)!;
        const b = pointAlongCum(pts, cum, t)!;
        expect(b.x).toBeCloseTo(a.x, 9);
        expect(b.y).toBeCloseTo(a.y, 9);
      }
    }
    expect(pointAlongCum([[1, 2]], [0], 0.5)).toBeNull();
    expect(pointAlongCum([[1, 2], [1, 2]], [0, 0], 0.5)).toEqual({ x: 1, y: 2 });
  });
});
