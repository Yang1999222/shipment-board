/** v2.51.0 3D 地球补完：云层、浮卡、放大镜、方向光点、总览真实路径（编造的数据）。 */
import { describe, expect, it } from "vitest";
import { cloudAlpha, cloudField, crowdedGroup, leaderEnd, placeCard, pointAlong } from "../src/domain/globe.ts";
import { overviewPath } from "../src/lib/transitMapApi.ts";

describe("cloudField", () => {
  const w = 128;
  const h = 64;
  const f = cloudField(w, h);
  it("is deterministic and partly cloudy", () => {
    expect(cloudField(w, h)).toEqual(f);
    const covered = f.filter((v) => v > 40).length / f.length;
    expect(covered).toBeGreaterThan(0.08);
    expect(covered).toBeLessThan(0.7);
    expect(cloudField(w, h, 8)).not.toEqual(f);
  });
  it("wraps around in longitude (no seam at the date line)", () => {
    let diff = 0;
    for (let j = 0; j < h; j++) diff += Math.abs(f[j * w]! - f[j * w + w - 1]!);
    let inner = 0;
    for (let j = 0; j < h; j++) inner += Math.abs(f[j * w + 60]! - f[j * w + 61]!);
    expect(diff / h).toBeLessThan(inner / h + 12);
  });
  it("samples by lat / lon with drift", () => {
    expect(cloudAlpha(f, w, h, 0, 10, 0)).toBe(cloudAlpha(f, w, h, 0, 40, 30));
    expect(cloudAlpha(f, w, h, 95, 0)).toBeGreaterThanOrEqual(0);
  });
});

describe("placeCard", () => {
  const bounds = { w: 400, h: 300 };
  it("puts the card up-right first, then avoids taken boxes and edges", () => {
    const a = placeCard({ x: 100, y: 150 }, { w: 80, h: 22 }, [], bounds)!;
    expect(a).toEqual({ x: 116, y: 112, w: 80, h: 22 });
    const b = placeCard({ x: 200, y: 150 }, { w: 80, h: 22 }, [{ x: 216, y: 112, w: 80, h: 22 }], bounds)!;
    expect(b).toEqual({ x: 104, y: 112, w: 80, h: 22 });
    // 左上出界、右上被占 → 右下
    const c = placeCard({ x: 100, y: 150 }, { w: 80, h: 22 }, [a], bounds)!;
    expect(c).toEqual({ x: 116, y: 166, w: 80, h: 22 });
    const edge = placeCard({ x: 390, y: 10 }, { w: 80, h: 22 }, [], bounds)!;
    expect(edge.x + edge.w).toBeLessThanOrEqual(394);
    expect(edge.y).toBeGreaterThanOrEqual(6);
    expect(placeCard({ x: 10, y: 10 }, { w: 500, h: 22 }, [], bounds)).toBeNull();
  });
  it("draws the leader to the nearest card edge", () => {
    expect(leaderEnd({ x: 100, y: 150 }, { x: 116, y: 112, w: 80, h: 22 })).toEqual({ x: 116, y: 134 });
  });
});

describe("crowdedGroup", () => {
  it("finds the biggest chain of close stops", () => {
    expect(crowdedGroup([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 210, y: 5 }, { x: 228, y: 8 }, { x: 0, y: 100 }])).toEqual([1, 2, 3]);
    expect(crowdedGroup([{ x: 0, y: 0 }, { x: 100, y: 0 }])).toEqual([]);
  });
});

describe("pointAlong", () => {
  it("walks a polyline by length", () => {
    const pts: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
    ];
    expect(pointAlong(pts, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(pts, 0.25)).toEqual({ x: 5, y: 0 });
    expect(pointAlong(pts, 0.75)).toEqual({ x: 10, y: 5 });
    expect(pointAlong(pts, 1)).toEqual({ x: 10, y: 10 });
    expect(pointAlong([[1, 1]], 0.5)).toBeNull();
  });
});

describe("overviewPath", () => {
  const node = (place: string) => ({ place, label: place, firstAt: null, lastAt: null, summary: null });
  it("follows the reported places, then the destination", () => {
    const p = overviewPath({ origin: "delaware", nodes: [node("delaware"), node("unknown-x"), node("shanghai"), node("ningbo")], current: "ningbo", dest: "hangzhou" });
    expect(p.done.map((x) => x.key)).toEqual(["delaware", "shanghai", "ningbo"]);
    expect(p.dest?.key).toBe("hangzhou");
  });
  it("drops the destination when already there, and works without nodes", () => {
    expect(overviewPath({ origin: "delaware", nodes: [], current: "ningbo", dest: "ningbo" })).toMatchObject({ dest: null });
    expect(overviewPath({ origin: null, nodes: [], current: "shanghai", dest: "hangzhou" }).done.map((x) => x.key)).toEqual(["shanghai"]);
  });
});
