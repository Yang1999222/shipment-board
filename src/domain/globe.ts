/**
 * v2.45.0 运输地图 · 3D 地球（Stitch v1.7.1 `3d_5.md`）的数学部分：正射投影、反投影、大圆航线、
 * 太阳直射点（昼夜分界）、镜头飞行插值。纯函数，渲染在 components/GlobeView.tsx。
 *
 * 镜头 = 地球正中对着的经纬度（lat0, lon0）+ 缩放（1 = 整个地球放得下）。
 */

import type { LightColor } from "../../shared/domain/packageLight.ts";

export type Camera = { lat: number; lon: number; zoom: number };

export const DEG = Math.PI / 180;
export const HOME: Camera = { lat: 22, lon: 150, zoom: 1 };
export const ZOOM_MIN = 0.8;
export const ZOOM_MAX = 3.2;
export const LAT_LIMIT = 80;

/** 地球上的状态灯颜色。底色一直是深的，所以各套配色都用夜间那组（src/status-light.css 的 ink；图例在 index.css）。 */
export const GLOBE_TONE: Record<LightColor, string> = {
  gray: "#96a3b1",
  blue: "#4aa8ff",
  purple: "#c08bff",
  yellow: "#f5c237",
  red: "#ff766a",
  green: "#7ccb3c",
  none: "#96a3b1",
};
/** 单包裹路线上已经走过的站（不是状态） */
export const GLOBE_PASSED = "#2dd4bf";

export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
export const clampLat = (lat: number) => Math.min(LAT_LIMIT, Math.max(-LAT_LIMIT, lat));
/** 经度归到 (-180, 180] */
export const wrapLon = (lon: number) => {
  const x = ((((lon + 180) % 360) + 360) % 360) - 180;
  return x === -180 ? 180 : x;
};

/** 经纬度 → 镜头坐标（单位球；z > 0 朝向观众）。r 是离球心的距离（航线抬高用）。 */
export function toView(lat: number, lon: number, cam: Pick<Camera, "lat" | "lon">, r = 1): { x: number; y: number; z: number } {
  const phi = lat * DEG;
  const dl = (lon - cam.lon) * DEG;
  const phi0 = cam.lat * DEG;
  const cp = Math.cos(phi);
  return {
    x: r * cp * Math.sin(dl),
    y: r * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * cp * Math.cos(dl)),
    z: r * (Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * cp * Math.cos(dl)),
  };
}

/** 镜头坐标里的点看不看得见：在球的正面，或者抬高到地平线外面（投影落在圆盘外）。 */
export function visible(v: { x: number; y: number; z: number }): boolean {
  return v.z > 0 || v.x * v.x + v.y * v.y > 1;
}

/** 屏幕上单位圆盘里的一点（x 向右、y 向上）→ 经纬度；在圆盘外返回 null。 */
export function fromView(x: number, y: number, cam: Pick<Camera, "lat" | "lon">): { lat: number; lon: number } | null {
  const rr = x * x + y * y;
  if (rr > 1) return null;
  const z = Math.sqrt(1 - rr);
  const phi0 = cam.lat * DEG;
  const s0 = Math.sin(phi0);
  const c0 = Math.cos(phi0);
  const lat = Math.asin(Math.max(-1, Math.min(1, z * s0 + y * c0))) / DEG;
  const lon = wrapLon(cam.lon + Math.atan2(x, z * c0 - y * s0) / DEG);
  return { lat, lon };
}

function vec(lat: number, lon: number): [number, number, number] {
  const p = lat * DEG;
  const l = lon * DEG;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

/** 两地之间的球面角（弧度）。 */
export function angleBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const u = vec(a.lat, a.lon);
  const v = vec(b.lat, b.lon);
  const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  return Math.acos(Math.max(-1, Math.min(1, d)));
}

/**
 * 大圆航线上的点（含两端），中间抬高成拱形：远的拱得高一些，最高离地面 lift × 弧长比例。
 * 返回 lat / lon / r（r = 1 + 抬高）。
 */
export function greatCircle(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
  steps = 48,
  lift = 0.18,
): { lat: number; lon: number; r: number }[] {
  const u = vec(a.lat, a.lon);
  const v = vec(b.lat, b.lon);
  const ang = angleBetween(a, b);
  const out: { lat: number; lon: number; r: number }[] = [];
  const n = Math.max(2, Math.ceil(steps * Math.max(0.15, ang / Math.PI)));
  const h = lift * Math.min(1, ang / (Math.PI / 2));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let p: [number, number, number];
    if (ang < 1e-6) p = u;
    else {
      const s = Math.sin(ang);
      const k1 = Math.sin((1 - t) * ang) / s;
      const k2 = Math.sin(t * ang) / s;
      p = [k1 * u[0] + k2 * v[0], k1 * u[1] + k2 * v[1], k1 * u[2] + k2 * v[2]];
    }
    const len = Math.hypot(p[0], p[1], p[2]) || 1;
    out.push({
      lat: Math.asin(p[2] / len) / DEG,
      lon: Math.atan2(p[1], p[0]) / DEG,
      r: 1 + h * Math.sin(Math.PI * t),
    });
  }
  return out;
}

/** 太阳直射点（近似，误差一两度，画昼夜分界够用）。 */
export function subsolar(ms: number): { lat: number; lon: number } {
  const d = new Date(ms);
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  const doy = (ms - start) / 86_400_000;
  const lat = -23.44 * Math.cos(((2 * Math.PI) / 365) * (doy + 10));
  const hours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  return { lat, lon: wrapLon((12 - hours) * 15) };
}

/** 一群地点的中心和要多大缩放才都放得下（单包裹轨迹、选中一条线时用）。 */
export function frame(points: { lat: number; lon: number }[]): Camera {
  if (!points.length) return HOME;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    const v = vec(p.lat, p.lon);
    x += v[0];
    y += v[1];
    z += v[2];
  }
  const len = Math.hypot(x, y, z);
  const center = len < 1e-6 ? { lat: points[0]!.lat, lon: points[0]!.lon } : { lat: Math.asin(z / len) / DEG, lon: Math.atan2(y, x) / DEG };
  const spread = Math.max(...points.map((p) => angleBetween(center, p)));
  // 看得见的半径 = sin(spread)；留 30% 边
  // 分得很开（大半个地球）就整个地球，不再缩小
  const zoom = spread < 0.02 ? 2.6 : Math.max(1, 0.7 / Math.sin(Math.min(spread, Math.PI / 2)));
  return { lat: clampLat(center.lat), lon: wrapLon(center.lon), zoom: clampZoom(zoom) };
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * 镜头飞行：t 从 0 到 1。经度走近的那一边；中途先拉远一点再推近（远距离飞行才看得出来）。
 */
export function flyStep(from: Camera, to: Camera, t: number): Camera {
  const k = ease(Math.min(1, Math.max(0, t)));
  const dLon = wrapLon(to.lon - from.lon);
  const dist = angleBetween(from, to) / Math.PI;
  const pull = 1 - 0.35 * dist * Math.sin(Math.PI * k);
  return {
    lat: from.lat + (to.lat - from.lat) * k,
    lon: wrapLon(from.lon + dLon * k),
    zoom: clampZoom((from.zoom + (to.zoom - from.zoom) * k) * pull),
  };
}

/** 屏幕点到线段的距离（点航线用）。 */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/* ---------------- v2.51.0 云层、浮卡、放大镜、方向光点 ---------------- */

/** 32 位整数哈希（确定性：同一个 seed 每次一样）。 */
function hash2(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * 程序生成的云（不用外部贴图，没有版权问题）：值噪声叠 5 层，经度方向首尾相接（左右无缝），
 * 两极淡一些。返回 w×h 的不透明度 0–255。
 */
export function cloudField(w: number, h: number, seed = 7): Uint8Array {
  const out = new Uint8Array(w * h);
  const octaves = [
    { cells: 6, amp: 0.5 },
    { cells: 12, amp: 0.25 },
    { cells: 24, amp: 0.13 },
    { cells: 48, amp: 0.08 },
    { cells: 96, amp: 0.04 },
  ];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let j = 0; j < h; j++) {
    const lat = Math.abs(j / (h - 1) - 0.5) * 2; // 0 赤道 … 1 两极
    const band = 0.75 + 0.35 * Math.cos(lat * Math.PI * 1.5) ** 2; // 中纬度多、两极少
    for (let i = 0; i < w; i++) {
      let v = 0;
      for (let k = 0; k < octaves.length; k++) {
        const { cells, amp } = octaves[k]!;
        const rows = Math.max(2, Math.round(cells / 2));
        const fx = (i / w) * cells;
        const fy = (j / (h - 1)) * rows;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = smooth(fx - x0);
        const ty = smooth(fy - y0);
        const xa = ((x0 % cells) + cells) % cells;
        const xb = (xa + 1) % cells; // 经度方向循环
        const s = seed + k * 101;
        const a = hash2(xa, y0, s);
        const b = hash2(xb, y0, s);
        const c = hash2(xa, y0 + 1, s);
        const d = hash2(xb, y0 + 1, s);
        v += amp * ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty);
      }
      // 只留浓的地方，边缘柔和
      const t = Math.min(1, Math.max(0, (v * band - 0.5) / 0.28));
      out[j * w + i] = Math.round(t * t * (3 - 2 * t) * 255);
    }
  }
  return out;
}

/** 云图上取 (经度, 纬度) 的不透明度（0–1），shift = 云整体向东漂移的度数。 */
export function cloudAlpha(field: Uint8Array, w: number, h: number, lat: number, lon: number, shift = 0): number {
  let u = (lon - shift + 180) / 360;
  u -= Math.floor(u);
  const v = Math.min(1, Math.max(0, (90 - lat) / 180));
  const x = Math.min(w - 1, Math.floor(u * w));
  const y = Math.min(h - 1, Math.floor(v * (h - 1)));
  return field[y * w + x]! / 255;
}

export type Box = { x: number; y: number; w: number; h: number };

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 地球上的浮卡：离锚点 gap 像素，按 右上、左上、右下、左下、正上、正下 挑第一个
 * 不出界、不压已放卡片（和要避开的区域）的位置；都不行返回 null（不画）。
 */
export function placeCard(
  anchor: { x: number; y: number },
  size: { w: number; h: number },
  taken: readonly Box[],
  bounds: { w: number; h: number; pad?: number },
  gap = 16,
): Box | null {
  const pad = bounds.pad ?? 6;
  const { w, h } = size;
  const cands: [number, number][] = [
    [anchor.x + gap, anchor.y - gap - h],
    [anchor.x - gap - w, anchor.y - gap - h],
    [anchor.x + gap, anchor.y + gap],
    [anchor.x - gap - w, anchor.y + gap],
    [anchor.x - w / 2, anchor.y - gap * 1.5 - h],
    [anchor.x - w / 2, anchor.y + gap * 1.5],
  ];
  for (const [x, y] of cands) {
    const box = { x, y, w, h };
    if (x < pad || y < pad || x + w > bounds.w - pad || y + h > bounds.h - pad) continue;
    if (taken.some((t) => overlap(t, box))) continue;
    return box;
  }
  return null;
}

/** 引线落在卡片边上离锚点最近的那一点。 */
export function leaderEnd(anchor: { x: number; y: number }, box: Box): { x: number; y: number } {
  return { x: Math.max(box.x, Math.min(box.x + box.w, anchor.x)), y: Math.max(box.y, Math.min(box.y + box.h, anchor.y)) };
}

/**
 * 屏幕上挤在一起的站点（两两相邻 < minGap 像素连成一串）：返回最大那一串的下标（≥ 2 个才算），
 * 给「放大镜」用；没有挤的返回 []。
 */
export function crowdedGroup(points: readonly { x: number; y: number }[], minGap = 26): number[] {
  const n = points.length;
  const parent = points.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      if (Math.hypot(points[i]!.x - points[j]!.x, points[i]!.y - points[j]!.y) < minGap) parent[find(i)] = find(j);
    }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    groups.set(r, [...(groups.get(r) || []), i]);
  }
  let best: number[] = [];
  for (const g of groups.values()) if (g.length >= 2 && g.length > best.length) best = g;
  return best;
}

/** 折线上按长度比例 t（0–1）取一点（方向光点用）；少于两点返回 null。 */
export function pointAlong(pts: readonly [number, number][], t: number): { x: number; y: number } | null {
  if (pts.length < 2) return null;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  if (total === 0) return { x: pts[0]![0], y: pts[0]![1] };
  let left = Math.min(1, Math.max(0, t)) * total;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    const d = Math.hypot(bx - ax, by - ay);
    if (left <= d || i === pts.length - 1) {
      const k = d === 0 ? 0 : Math.min(1, left / d);
      return { x: ax + (bx - ax) * k, y: ay + (by - ay) * k };
    }
    left -= d;
  }
  return null;
}

/** 折线各点的累计长度（v2.60.2：光点每帧要取好几个位置，长度只算一次）。 */
export function cumLengths(pts: readonly [number, number][]): number[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  return cum;
}

/** 同 pointAlong，用 cumLengths 算好的累计长度。 */
export function pointAlongCum(pts: readonly [number, number][], cum: readonly number[], t: number): { x: number; y: number } | null {
  if (pts.length < 2) return null;
  const total = cum[cum.length - 1]!;
  if (total === 0) return { x: pts[0]![0], y: pts[0]![1] };
  const d = Math.min(1, Math.max(0, t)) * total;
  for (let i = 1; i < pts.length; i++) {
    if (d <= cum[i]! || i === pts.length - 1) {
      const seg = cum[i]! - cum[i - 1]!;
      const k = seg === 0 ? 0 : Math.min(1, (d - cum[i - 1]!) / seg);
      const [x0, y0] = pts[i - 1]!;
      const [x1, y1] = pts[i]!;
      return { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k };
    }
  }
  return null;
}
