/**
 * 运输地图 · 3D 地球那一层的像素：逐点反投影贴卫星图，加昼夜明暗、云层和边缘抗锯齿。
 * 一张四十多万个点，慢的电脑要算几十毫秒，所以平时放在后台线程里算（lib/globe.worker.ts）。纯函数。
 */
import { cloudAlpha, cloudField, DEG, subsolar, type Camera } from "./globe.ts";

/** 地球那层最多算这么多像素（再多拖动会卡） */
const MAX_PIXELS = 420_000;
/** 云图大小（经度 × 纬度） */
const CLOUD_W = 512;
const CLOUD_H = 256;
/** 没缩放时地球半径占短边的几成 */
export const GLOBE_FILL = 0.43;

export type GlobeShot = {
  cam: Camera;
  /** 画布多大（屏幕上的像素） */
  w: number;
  h: number;
  /** 什么时刻的昼夜 */
  at: number;
  /** 云向东漂了多少度；-1 = 不画云 */
  drift: number;
};
export type EarthPixels = { data: Uint8ClampedArray; w: number; h: number };

/** 这张画布实际算多少个点 */
export function shotSize({ w, h }: Pick<GlobeShot, "w" | "h">): { k: number; bw: number; bh: number } {
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  return { k, bw: Math.max(1, Math.round(w * k)), bh: Math.max(1, Math.round(h * k)) };
}

let cloudCache: Uint8Array | null = null;
/** 云图第一次用到时生成一次 */
export const clouds = () => (cloudCache ??= cloudField(CLOUD_W, CLOUD_H));

/** 把一张地球画进 out（长度 = bw × bh × 4，要先清零；圆盘外面不动）。 */
export function paintShot(shot: GlobeShot, tex: EarthPixels, out: Uint8ClampedArray): void {
  const { cam, w, h, drift } = shot;
  const { k, bw, bh } = shotSize(shot);
  const { w: tw, h: th, data: td } = tex;
  const phi0 = cam.lat * DEG;
  const s0 = Math.sin(phi0);
  const c0 = Math.cos(phi0);
  const lon0 = cam.lon * DEG;
  const sun = subsolar(shot.at);
  const sd = Math.sin(sun.lat * DEG);
  const cd = Math.cos(sun.lat * DEG);
  const ls = sun.lon * DEG;
  const cf = drift >= 0 ? clouds() : null;
  const kR = Math.min(w, h) * GLOBE_FILL * cam.zoom * k;
  const kcx = (w / 2) * k;
  const kcy = (h / 2) * k;
  const y0 = Math.max(0, Math.floor(kcy - kR));
  const y1 = Math.min(bh - 1, Math.ceil(kcy + kR));
  const x0 = Math.max(0, Math.floor(kcx - kR));
  const x1 = Math.min(bw - 1, Math.ceil(kcx + kR));
  for (let j = y0; j <= y1; j++) {
    const y = (kcy - (j + 0.5)) / kR;
    for (let i = x0; i <= x1; i++) {
      const x = (i + 0.5 - kcx) / kR;
      const rr = x * x + y * y;
      if (rr > 1) continue;
      const z = Math.sqrt(1 - rr);
      const sinLat = z * s0 + y * c0;
      const lam = lon0 + Math.atan2(x, z * c0 - y * s0);
      const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
      let u = lam / (2 * Math.PI) + 0.5;
      u -= Math.floor(u);
      const v = 0.5 - Math.asin(sinLat) / Math.PI;
      const tx = Math.min(tw - 1, (u * tw) | 0);
      const ty = Math.min(th - 1, Math.max(0, (v * th) | 0));
      const ti = (ty * tw + tx) * 4;
      // 昼夜：太阳高度决定亮度，分界处平滑过渡；边缘稍暗显得立体
      const dot = sinLat * sd + cosLat * cd * Math.cos(lam - ls);
      const t = Math.min(1, Math.max(0, (dot + 0.12) / 0.32));
      const day = t * t * (3 - 2 * t);
      // 卫星图本身偏暗：白天提亮 35%，夜里留 30% 看得清大陆
      const shade = (0.3 + 1.05 * day) * (0.74 + 0.26 * z);
      const o = (j * bw + i) * 4;
      let r0 = td[ti]! * shade;
      let g0 = td[ti + 1]! * shade;
      let b0 = td[ti + 2]! * shade + (1 - day) * 14;
      if (cf) {
        // 云：稀薄半透明，跟着昼夜变亮变暗
        const a = cloudAlpha(cf, CLOUD_W, CLOUD_H, Math.asin(sinLat) / DEG, lam / DEG, drift) * 0.62;
        if (a > 0.01) {
          const lit = (40 + 215 * day) * (0.8 + 0.2 * z);
          r0 = r0 * (1 - a) + lit * a;
          g0 = g0 * (1 - a) + lit * a;
          b0 = b0 * (1 - a) + (lit + 8) * a;
        }
      }
      out[o] = Math.min(255, r0);
      out[o + 1] = Math.min(255, g0);
      out[o + 2] = Math.min(255, b0);
      // 边缘抗锯齿
      out[o + 3] = rr > 0.985 ? Math.max(0, Math.min(255, ((1 - rr) / 0.015) * 255)) : 255;
    }
  }
}
