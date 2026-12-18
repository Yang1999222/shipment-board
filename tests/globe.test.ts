import { describe, expect, it } from "vitest";
import {
  HOME,
  ZOOM_MAX,
  angleBetween,
  clampLat,
  distToSegment,
  flyStep,
  frame,
  fromView,
  greatCircle,
  subsolar,
  toView,
  visible,
  wrapLon,
} from "../src/domain/globe.ts";

const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("globe math", () => {
  it("wraps longitude into (-180, 180]", () => {
    expect(wrapLon(190)).toBe(-170);
    expect(wrapLon(-190)).toBe(170);
    expect(wrapLon(-180)).toBe(180);
    expect(wrapLon(540)).toBe(180);
    expect(clampLat(95)).toBe(80);
  });

  it("puts the camera centre at the middle of the disc, facing the viewer", () => {
    const v = toView(31.23, 121.47, { lat: 31.23, lon: 121.47 });
    close(v.x, 0);
    close(v.y, 0);
    close(v.z, 1);
    // east of centre goes right, north goes up
    expect(toView(31.23, 130, { lat: 31.23, lon: 121.47 }).x).toBeGreaterThan(0);
    expect(toView(40, 121.47, { lat: 31.23, lon: 121.47 }).y).toBeGreaterThan(0);
  });

  it("culls the far side but keeps raised arcs that stick out past the limb", () => {
    const cam = { lat: 0, lon: 0 };
    expect(visible(toView(0, 180, cam))).toBe(false);
    expect(visible(toView(0, 30, cam))).toBe(true);
    // just behind the limb, raised 20%: projects outside the disc → visible
    expect(visible(toView(0, 95, cam, 1.2))).toBe(true);
  });

  it("inverts the projection", () => {
    const cam = { lat: 22, lon: 150 };
    for (const [lat, lon] of [
      [35.68, 139.69],
      [-33.87, 151.21],
      [22, 150],
      [60, -170],
    ] as const) {
      const v = toView(lat, lon, cam);
      if (v.z <= 0) continue;
      const back = fromView(v.x, v.y, cam)!;
      close(back.lat, lat, 1e-6);
      close(wrapLon(back.lon - lon), 0, 1e-6);
    }
    expect(fromView(0.9, 0.9, cam)).toBeNull();
  });

  it("great-circle arcs start and end on the places and bulge in between", () => {
    const a = { lat: 39.16, lon: -75.52 };
    const b = { lat: 29.87, lon: 121.55 };
    const pts = greatCircle(a, b);
    close(pts[0]!.lat, a.lat, 1e-9);
    close(pts[0]!.lon, a.lon, 1e-9);
    close(pts.at(-1)!.lat, b.lat, 1e-9);
    close(pts.at(-1)!.lon, b.lon, 1e-9);
    expect(pts[0]!.r).toBe(1);
    expect(pts.at(-1)!.r).toBeCloseTo(1, 9);
    const mid = pts[Math.floor(pts.length / 2)]!;
    expect(mid.r).toBeGreaterThan(1.1);
    // the Delaware → Ningbo arc goes over the Arctic, not across the Atlantic
    expect(Math.max(...pts.map((p) => p.lat))).toBeGreaterThan(60);
    // the same place twice: no NaN
    expect(greatCircle(a, a).every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))).toBe(true);
  });

  it("measures angles between places", () => {
    close(angleBetween({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }), Math.PI / 2);
    close(angleBetween({ lat: 90, lon: 0 }, { lat: -90, lon: 0 }), Math.PI);
  });

  it("puts the sun over the Tropic of Cancer in June and over Greenwich at noon UTC", () => {
    const june = subsolar(Date.UTC(2026, 5, 21, 12, 0));
    expect(june.lat).toBeGreaterThan(23);
    expect(Math.abs(june.lon)).toBeLessThan(1);
    const dec = subsolar(Date.UTC(2026, 11, 21, 0, 0));
    expect(dec.lat).toBeLessThan(-23);
    expect(dec.lon).toBe(180);
  });

  it("frames nearby places tightly and spread-out places as the whole globe", () => {
    const near = frame([
      { lat: 31.23, lon: 121.47 },
      { lat: 29.87, lon: 121.55 },
    ]);
    expect(near.zoom).toBeGreaterThan(2);
    close(near.lat, 30.55, 0.1);
    const far = frame([
      { lat: 39.16, lon: -75.52 },
      { lat: 31.23, lon: 121.47 },
    ]);
    expect(far.zoom).toBe(1);
    expect(frame([{ lat: 10, lon: 20 }]).zoom).toBeLessThanOrEqual(ZOOM_MAX);
    expect(frame([])).toEqual(HOME);
  });

  it("flies the short way round and lands exactly", () => {
    const from = { lat: 0, lon: 170, zoom: 1 };
    const to = { lat: 10, lon: -170, zoom: 2 };
    const half = flyStep(from, to, 0.5);
    // crosses the date line instead of going 340° the other way
    expect(Math.abs(half.lon)).toBeGreaterThan(170);
    expect(flyStep(from, to, 1)).toEqual({ lat: 10, lon: -170, zoom: 2 });
    expect(flyStep(from, to, 0)).toEqual(from);
  });

  it("measures distance from a point to a segment", () => {
    expect(distToSegment(5, 3, 0, 0, 10, 0)).toBe(3);
    expect(distToSegment(-4, 3, 0, 0, 10, 0)).toBe(5);
    expect(distToSegment(1, 1, 2, 2, 2, 2)).toBeCloseTo(Math.SQRT2);
  });
});
