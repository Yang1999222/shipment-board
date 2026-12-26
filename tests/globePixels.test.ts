import { describe, expect, it } from "vitest";
import { paintShot, shotSize, type EarthPixels, type GlobeShot } from "../src/domain/globePixels.ts";
import { subsolar } from "../src/domain/globe.ts";

/** 西半球红、东半球绿、南半球再加蓝，按颜色认得出贴的是哪一块 */
const earth: EarthPixels = { w: 64, h: 32, data: new Uint8ClampedArray(64 * 32 * 4) };
for (let y = 0; y < 32; y++)
  for (let x = 0; x < 64; x++) earth.data.set([x < 32 ? 100 : 0, x < 32 ? 0 : 100, y < 16 ? 0 : 100, 255], (y * 64 + x) * 4);

const at = Date.UTC(2026, 5, 21, 12);
const sun = subsolar(at);
const shot = (o: Partial<GlobeShot> = {}): GlobeShot => ({ cam: { lat: 30, lon: sun.lon + 40, zoom: 1 }, w: 200, h: 100, at, drift: -1, ...o });
function paint(s: GlobeShot) {
  const { bw, bh } = shotSize(s);
  const out = new Uint8ClampedArray(bw * bh * 4);
  paintShot(s, earth, out);
  return { out, px: (x: number, y: number) => [...out.slice((Math.floor(y * bh) * bw + Math.floor(x * bw)) * 4).slice(0, 4)] };
}

describe("地球那层的像素", () => {
  it("大屏幕最多算 42 万个点，小的一点对一点", () => {
    expect(shotSize({ w: 200, h: 100 })).toEqual({ k: 1, bw: 200, bh: 100 });
    const big = shotSize({ w: 2560, h: 1440 });
    expect(big.bw * big.bh).toBeLessThan(422_000);
    expect(big.bw / big.bh).toBeCloseTo(16 / 9, 2);
  });

  it("镜头对着哪里，正中就是卫星图上的哪里；圆盘外面空着", () => {
    const east = paint(shot());
    expect(east.px(0.5, 0.5)[1]).toBeGreaterThan(60);
    expect(east.px(0.5, 0.5)[0]).toBe(0);
    const west = paint(shot({ cam: { lat: -30, lon: -40, zoom: 1 } }));
    expect(west.px(0.5, 0.5)[0]).toBeGreaterThan(60);
    expect(west.px(0.5, 0.5)[2]).toBeGreaterThan(60);
    expect(east.px(0.02, 0.5)).toEqual([0, 0, 0, 0]);
    expect(east.px(0.5, 0.5)[3]).toBe(255);
  });

  it("放大以后圆盘变大", () => {
    const edge = (zoom: number) => paint(shot({ cam: { lat: 30, lon: 40, zoom } })).px(0.2, 0.5)[3];
    expect([edge(1), edge(2)]).toEqual([0, 255]);
  });

  it("背着太阳的一面暗", () => {
    const night = paint(shot({ cam: { lat: 0, lon: sun.lon + 170, zoom: 1 } })).px(0.5, 0.5);
    const day = paint(shot({ cam: { lat: 0, lon: sun.lon + 10, zoom: 1 } })).px(0.5, 0.5);
    expect(Math.max(...night.slice(0, 3))).toBeLessThan(Math.max(...day.slice(0, 3)) / 2);
  });

  it("云能关；漂了以后换地方", () => {
    const [off, on, moved] = [-1, 0, 30].map((drift) => paint(shot({ drift })).out);
    expect(on).not.toEqual(off);
    expect(moved).not.toEqual(on);
  });
});
