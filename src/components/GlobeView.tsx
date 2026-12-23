/**
 * v2.45.0 运输地图 · 3D 地球（Stitch v1.7.1 `3d_5.md`）。
 *
 * 不引新依赖：Canvas 2D 逐像素反投影贴卫星图（NASA Blue Marble，public/earth-blue-marble-1024.jpg），
 * 加昼夜明暗和大气边缘；航线、地点、标签画在上面一层。地球那层只在镜头动了才重算，
 * 上面一层每帧画（停更的红圈要闪）。拖动旋转带惯性，滚轮平滑缩放，点线 / 点地点飞过去。
 *
 * v2.51.0 补完（Stitch 3d_5 / 3d_6）：程序生成的云层（慢慢向东漂，可关）；总览的线按轨迹里报过的地点连；
 * 走过的航段上有方向光点；单包裹的站点用带引线的浮卡（停更的红卡），挤在一起的站点在右下角放大镜里看。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  HOME,
  clampLat,
  clampZoom,
  distToSegment,
  flyStep,
  greatCircle,
  subsolar,
  toView,
  visible,
  wrapLon,
  DEG,
  GLOBE_TONE,
  cloudAlpha,
  cloudField,
  crowdedGroup,
  leaderEnd,
  placeCard,
  cumLengths,
  pointAlongCum,
  type Box,
  type Camera,
} from "../domain/globe.ts";
import { placeByKey } from "../domain/places.ts";
import { isFullscreen } from "../lib/pageHidden.ts";
import { stamp, type MapPrefs, type MapRow, type RouteStop } from "../lib/transitMapApi.ts";
import { buildOverviewPlan, type OverviewPlan } from "../lib/globePlan.ts";

const onFullscreen = (changed: () => void) => {
  document.addEventListener("fullscreenchange", changed);
  return () => document.removeEventListener("fullscreenchange", changed);
};
const mapIsFull = () => isFullscreen(".tm-map");

const TEXTURE_URL = `${import.meta.env.BASE_URL}earth-blue-marble-1024.jpg`;
/** 地球那层最多算这么多像素（再多拖动会卡） */
const MAX_PIXELS = 420_000;

const STALE = "#ef4444";

/** 云图大小（经度 × 纬度），第一次用到时生成一次 */
const CLOUD_W = 512;
const CLOUD_H = 256;
let cloudCache: Uint8Array | null = null;
const clouds = () => (cloudCache ??= cloudField(CLOUD_W, CLOUD_H));
/** 云每秒向东漂多少度；每 0.25° 重算一次地球那层（约 5 秒一次） */
const CLOUD_DRIFT = 0.05;
const CLOUD_KEY = "wuliu-globe-clouds-v1";
const readClouds = () => {
  try {
    return window.localStorage.getItem(CLOUD_KEY) !== "0";
  } catch {
    return true;
  }
};

/** 「停更 72 小时」「停更 4 天」 */
function quietText(lastAt: string | null, nowMs: number): string {
  const t = lastAt ? Date.parse(lastAt) : NaN;
  if (!Number.isFinite(t)) return "停更";
  const hours = Math.max(0, Math.floor((nowMs - t) / 3_600_000));
  return hours < 96 ? `停更 ${hours} 小时` : `停更 ${Math.floor(hours / 24)} 天`;
}

export type GlobePick = { label: string; rows: MapRow[]; fx: number };

type Hit =
  | { kind: "place"; x: number; y: number; r: number; label: string; rows: MapRow[] }
  | { kind: "line"; pts: [number, number][]; row: MapRow };

/** canvas 留着给放大镜用浏览器的平滑缩放 */
type Texture = { data: Uint8ClampedArray; w: number; h: number; canvas: HTMLCanvasElement };

let textureCache: Promise<Texture> | null = null;
function loadTexture(): Promise<Texture> {
  if (!textureCache) {
    textureCache = new Promise<Texture>((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d", { willReadFrequently: true });
        if (!g) return reject(new Error("canvas 不可用"));
        g.drawImage(img, 0, 0);
        resolve({ data: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, canvas: c });
      };
      img.onerror = () => reject(new Error("卫星底图读不出来"));
      img.src = TEXTURE_URL;
    }).catch((e) => {
      textureCache = null;
      throw e;
    });
  }
  return textureCache;
}

const reducedMotion = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/** 线和标记的颜色：停更的按清关中的琥珀色（和二维地图一样），当前位置再加红圈。 */
const toneOf = (r: MapRow) => (r.stale ? "customs" : r.phase);

/** 光点：带光晕的小白点按颜色先画好一张，之后每帧直接贴（以前每个点现做 shadowBlur 模糊，很慢）。 */
const glowCache = new Map<string, HTMLCanvasElement>();
const GLOW_HALF = 14;
function glowSprite(color: string, dpr: number): HTMLCanvasElement {
  const k = `${color}|${dpr}`;
  let c = glowCache.get(k);
  if (c) return c;
  c = document.createElement("canvas");
  c.width = c.height = Math.ceil(GLOW_HALF * 2 * dpr);
  const g = c.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#ffffff";
  g.shadowColor = color;
  g.shadowBlur = 8;
  g.beginPath();
  g.arc(GLOW_HALF, GLOW_HALF, 2.4, 0, Math.PI * 2);
  g.fill();
  glowCache.set(k, c);
  return c;
}

export function GlobeView({
  rows,
  stops,
  single,
  layers,
  selected,
  focus,
  onPick,
  onBackground,
  onFailed,
}: {
  rows: MapRow[];
  /** 单包裹轨迹的站点（single 时用） */
  stops: RouteStop[];
  single: MapRow | null;
  layers: MapPrefs["layers"];
  selected: string | null;
  /** 要飞过去的镜头；key 变了才飞 */
  focus: { key: string; cam: Camera } | null;
  onPick: (p: GlobePick) => void;
  onBackground: () => void;
  /** 底图读不出来（可以退回二维） */
  onFailed?: (message: string) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState("");
  const [auto, setAuto] = useState(() => !reducedMotion());
  const full = useSyncExternalStore(onFullscreen, mapIsFull);
  const [zoomPct, setZoomPct] = useState(100);
  const [cloudsOn, setCloudsOn] = useState(readClouds);

  // 渲染要读的东西放 ref，动画循环里不用重新订阅
  const props = useRef({ rows, stops, single, layers, selected });
  props.current = { rows, stops, single, layers, selected };
  const planRef = useRef<OverviewPlan | null>(null);
  const st = useRef({
    cam: { ...HOME } as Camera,
    zoomTo: HOME.zoom,
    vel: { lon: 0, lat: 0 },
    fly: null as null | { from: Camera; to: Camera; t0: number; ms: number },
    drag: null as null | { x: number; y: number; lastX: number; lastY: number; lastT: number; moved: boolean; id: number },
    idleUntil: 0,
    /** 自动旋转攒下、还没转的角度（度） */
    autoAcc: 0,
    globeKey: "",
    hits: [] as Hit[],
    tex: null as Texture | null,
    buf: null as HTMLCanvasElement | null,
    size: { w: 0, h: 0, dpr: 1 },
    auto,
    clouds: cloudsOn,
    dirty: true,
    inset: null as null | { key: string; img: HTMLCanvasElement },
  });
  st.current.auto = auto;
  if (st.current.clouds !== cloudsOn) {
    st.current.clouds = cloudsOn;
    st.current.globeKey = "";
    st.current.dirty = true;
  }

  function toggleClouds() {
    const next = !cloudsOn;
    setCloudsOn(next);
    try {
      window.localStorage.setItem(CLOUD_KEY, next ? "1" : "0");
    } catch {
      /* not remembered */
    }
  }

  const flyTo = (to: Camera, ms = 1100) => {
    const s = st.current;
    s.vel = { lon: 0, lat: 0 };
    if (reducedMotion()) {
      s.cam = { ...to };
      s.zoomTo = to.zoom;
      s.fly = null;
      s.dirty = true;
      return;
    }
    s.fly = { from: { ...s.cam }, to, t0: performance.now(), ms };
    s.idleUntil = performance.now() + ms + 4000;
  };

  // 底图
  useEffect(() => {
    let alive = true;
    loadTexture()
      .then((t) => {
        if (!alive) return;
        st.current.tex = t;
        st.current.dirty = true;
        setFailed("");
      })
      .catch((e: Error) => {
        if (!alive) return;
        setFailed(e.message);
        onFailed?.(e.message);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 外面要求飞到哪
  const focusKey = focus?.key;
  useEffect(() => {
    if (focus) flyTo(focus.cam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  // 选中 / 数据变了要重画上层
  useEffect(() => {
    st.current.dirty = true;
  }, [rows, stops, single, layers, selected]);

  // 尺寸
  useEffect(() => {
    const el = wrapRef.current;
    const c = canvasRef.current;
    if (!el || !c) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      st.current.size = { w: Math.max(1, r.width), h: Math.max(1, r.height), dpr };
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      st.current.globeKey = "";
      st.current.dirty = true;
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 动画循环
  useEffect(() => {
    let raf = 0;
    let lastZoomShown = 100;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const s = st.current;
      const c = canvasRef.current;
      if (!c || !s.tex) return;
      let moved = false;
      if (s.fly) {
        const t = (now - s.fly.t0) / s.fly.ms;
        s.cam = flyStep(s.fly.from, s.fly.to, t);
        s.zoomTo = s.cam.zoom;
        if (t >= 1) s.fly = null;
        moved = true;
      } else if (!s.drag) {
        if (Math.abs(s.vel.lon) > 0.01 || Math.abs(s.vel.lat) > 0.01) {
          s.cam = { ...s.cam, lon: wrapLon(s.cam.lon + s.vel.lon), lat: clampLat(s.cam.lat + s.vel.lat) };
          s.vel = { lon: s.vel.lon * 0.93, lat: s.vel.lat * 0.93 };
          moved = true;
        } else if (s.auto && now > s.idleUntil && !props.current.single && !props.current.selected) {
          // v2.60.2：速度不变（每帧 0.06°），但攒够约 1 个屏幕像素才转一次。
          // 以前每帧都整球重画（地球半径约 190 px 时每帧只挪 0.2 px），打开地图主线程一直满负荷。
          s.autoAcc += 0.06;
          const R = geometry().R;
          if (R <= 0 || s.autoAcc * DEG * R >= 1) {
            s.cam = { ...s.cam, lon: wrapLon(s.cam.lon + s.autoAcc) };
            s.autoAcc = 0;
            moved = true;
          }
        } else {
          s.autoAcc = 0;
        }
        if (Math.abs(s.zoomTo - s.cam.zoom) > 0.001) {
          s.cam = { ...s.cam, zoom: s.cam.zoom + (s.zoomTo - s.cam.zoom) * 0.18 };
          moved = true;
        }
      }
      const still = reducedMotion();
      const pulse = props.current.rows.some((r) => r.stale) && !still;
      // 方向光点要一直动；云每 0.25° 才重算地球那层（paintGlobe 按 key 判断）
      const flow = !still && (props.current.single ? props.current.stops.length > 1 : props.current.rows.length > 0);
      if (!moved && !s.dirty && !pulse && !flow) return;
      s.dirty = false;
      draw(c, now);
      const pct = Math.round(s.cam.zoom * 100);
      if (pct !== lastZoomShown) {
        lastZoomShown = pct;
        setZoomPct(pct);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  function geometry() {
    const { w, h } = st.current.size;
    const R = Math.min(w, h) * 0.43 * st.current.cam.zoom;
    return { w, h, cx: w / 2, cy: h / 2, R };
  }

  /** 地球那层：镜头 / 尺寸 / 太阳（每分钟）变了才重算。 */
  function paintGlobe(): HTMLCanvasElement {
    const s = st.current;
    const { w, h, cx, cy, R } = geometry();
    const minute = Math.floor(Date.now() / 60_000);
    const drift = s.clouds ? (reducedMotion() ? 0 : Math.floor((Date.now() / 1000) * CLOUD_DRIFT * 4) / 4) : -1;
    const key = `${s.cam.lat.toFixed(3)}|${s.cam.lon.toFixed(3)}|${s.cam.zoom.toFixed(4)}|${w}x${h}|${minute}|${drift}`;
    if (s.buf && s.globeKey === key) return s.buf;
    s.globeKey = key;
    const k = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
    const bw = Math.max(1, Math.round(w * k));
    const bh = Math.max(1, Math.round(h * k));
    const buf = s.buf || document.createElement("canvas");
    if (buf.width !== bw || buf.height !== bh) {
      buf.width = bw;
      buf.height = bh;
    }
    s.buf = buf;
    const g = buf.getContext("2d")!;
    const img = g.createImageData(bw, bh);
    const out = img.data;
    const tex = s.tex!;
    const tw = tex.w;
    const th = tex.h;
    const td = tex.data;
    const phi0 = s.cam.lat * DEG;
    const s0 = Math.sin(phi0);
    const c0 = Math.cos(phi0);
    const lon0 = s.cam.lon * DEG;
    const sun = subsolar(Date.now());
    const sd = Math.sin(sun.lat * DEG);
    const cd = Math.cos(sun.lat * DEG);
    const ls = sun.lon * DEG;
    const cf = drift >= 0 ? clouds() : null;
    const kR = R * k;
    const kcx = cx * k;
    const kcy = cy * k;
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
    g.putImageData(img, 0, 0);
    return buf;
  }

  function draw(c: HTMLCanvasElement, now: number) {
    const s = st.current;
    const { dpr } = s.size;
    const { w, h, cx, cy, R } = geometry();
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    // 深空
    g.fillStyle = "#020408";
    g.fillRect(0, 0, w, h);
    // 大气边缘
    const atm = g.createRadialGradient(cx, cy, R * 0.96, cx, cy, R * 1.1);
    atm.addColorStop(0, "rgba(110, 170, 255, 0.45)");
    atm.addColorStop(0.35, "rgba(90, 150, 255, 0.18)");
    atm.addColorStop(1, "rgba(60, 120, 255, 0)");
    g.fillStyle = atm;
    g.beginPath();
    g.arc(cx, cy, R * 1.1, 0, Math.PI * 2);
    g.fill();
    const buf = paintGlobe();
    g.imageSmoothingEnabled = true;
    g.drawImage(buf, 0, 0, w, h);

    const cam = s.cam;
    const P = (lat: number, lon: number, r = 1) => {
      const v = toView(lat, lon, cam, r);
      return { x: cx + R * v.x, y: cy - R * v.y, vis: visible(v), z: v.z };
    };
    const hits: Hit[] = [];
    const { rows: list, stops: sts, single: one, layers: lay, selected: sel } = props.current;

    const arc = (a: { lat: number; lon: number }, b: { lat: number; lon: number }, color: string, opts: { dashed?: boolean; width: number; alpha: number }) => {
      const pts = greatCircle(a, b);
      const screen: [number, number][] = [];
      g.save();
      g.strokeStyle = color;
      g.globalAlpha = opts.alpha;
      g.lineWidth = opts.width;
      g.lineCap = "round";
      g.setLineDash(opts.dashed ? [5, 5] : []);
      g.beginPath();
      let pen = false;
      for (const p of pts) {
        const q = P(p.lat, p.lon, p.r);
        if (!q.vis) {
          pen = false;
          continue;
        }
        if (pen) g.lineTo(q.x, q.y);
        else g.moveTo(q.x, q.y);
        pen = true;
        screen.push([q.x, q.y]);
      }
      g.stroke();
      g.restore();
      return screen;
    };

    const labels: { x: number; y: number; w: number; h: number }[] = [];
    const label = (x: number, y: number, text: string, strong = false) => {
      g.font = `${strong ? 600 : 500} 12px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif`;
      const tw = g.measureText(text).width + 12;
      const th = 20;
      // 右、左、上、下 四个位置挑一个不挡别的
      const cands = [
        [x + 10, y - th / 2],
        [x - 10 - tw, y - th / 2],
        [x - tw / 2, y - 12 - th],
        [x - tw / 2, y + 12],
      ];
      for (const [lx, ly] of cands) {
        const box = { x: lx!, y: ly!, w: tw, h: th };
        if (box.x < 4 || box.y < 4 || box.x + tw > w - 4 || box.y + th > h - 4) continue;
        if (labels.some((b) => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h)) continue;
        labels.push(box);
        g.fillStyle = "rgba(10, 16, 24, 0.78)";
        g.beginPath();
        g.roundRect(box.x, box.y, tw, th, 5);
        g.fill();
        g.fillStyle = strong ? "#ffffff" : "#dbe4ee";
        g.textBaseline = "middle";
        g.fillText(text, box.x + 6, box.y + th / 2 + 0.5);
        return;
      }
    };

    const pulseRing = (x: number, y: number) => {
      const t = reducedMotion() ? 0.5 : ((now / 1400) % 1);
      g.save();
      g.strokeStyle = STALE;
      g.globalAlpha = 1 - t;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, 7 + t * 12, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    };

    // 方向光点：沿走过的航段从起点流向当前位置
    /** n：几票走同一条线（光点叠在一起，透明度合起来算） */
    const flows: { pts: [number, number][]; color: string; alpha: number; n?: number }[] = [];
    const flowDots = () => {
      if (reducedMotion()) return;
      for (const f of flows) {
        // 累计长度只算一次，每个光点按它找位置（结果同 pointAlong）
        const cum = cumLengths(f.pts);
        const len = cum[cum.length - 1]!;
        if (len < 24) continue;
        const n = Math.min(3, Math.max(1, Math.round(len / 160)));
        for (let k = 0; k < n; k++) {
          const t = ((now / (1800 + len * 6)) + k / n) % 1;
          const q = pointAlongCum(f.pts, cum, t);
          if (!q) continue;
          g.globalAlpha = 1 - (1 - f.alpha * Math.sin(Math.PI * t)) ** (f.n ?? 1);
          g.drawImage(glowSprite(f.color, dpr), q.x - GLOW_HALF, q.y - GLOW_HALF, GLOW_HALF * 2, GLOW_HALF * 2);
          g.globalAlpha = 1;
        }
      }
    };
    // 浮卡要避开的地方：左上工具和说明、左下图例、右下缩放
    const reserved: Box[] = [
      { x: 0, y: 0, w: Math.min(w, 330), h: 82 },
      { x: 0, y: h - 58, w: Math.min(w, w * 0.62), h: 58 },
      { x: w - 76, y: h - 124, w: 76, h: 124 },
    ];

    if (one) {
      // 单包裹：一站一站连起来，走过的实线，没到的虚线
      const color = one.stale ? GLOBE_TONE.customs! : GLOBE_TONE[one.phase] || GLOBE_TONE.intl!;
      const walked: [number, number][] = [];
      for (let i = 1; i < sts.length; i++) {
        const a = sts[i - 1]!.place;
        const b = sts[i]!.place;
        const todo = sts[i]!.state === "todo";
        const pts = arc(a, b, color, { dashed: todo, width: 3, alpha: 1 });
        if (!todo) walked.push(...pts);
      }
      if (walked.length > 1) flows.push({ pts: walked, color, alpha: 1 });
      flowDots();
      const shown = sts.map((stop) => ({ stop, q: P(stop.place.lat, stop.place.lon) })).filter((x) => x.q.vis);
      // 挤在一起的站点：主画面只给其中最要紧的一个（当前位置，否则最后一个）挂卡，其余在放大镜里看
      const crowd = w >= 520 ? crowdedGroup(shown.map((x) => x.q)) : [];
      const crowdSet = new Set(crowd);
      const lead = crowd.length ? crowd.find((i) => shown[i]!.stop.state === "current") ?? crowd[crowd.length - 1]! : -1;
      const mr = 70;
      const mag = crowd.length ? { x: w - mr - 16, y: h - mr - 132, r: mr } : null;
      const taken: Box[] = [...reserved];
      if (mag) taken.push({ x: mag.x - mag.r - 4, y: mag.y - mag.r - 4, w: mag.r * 2 + 8, h: mag.r * 2 + 8 });
      for (const { stop, q } of shown) {
        if (stop.state === "current" && one.stale) pulseRing(q.x, q.y);
        // 和图例一致：走过的青绿、当前位置琥珀、没到的空心
        g.fillStyle = stop.state === "todo" ? "#0f172a" : stop.state === "current" ? GLOBE_TONE.customs! : GLOBE_TONE.intl!;
        g.strokeStyle = stop.state === "todo" ? color : "#0f172a";
        g.lineWidth = 2;
        g.beginPath();
        g.arc(q.x, q.y, 9, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        g.fillStyle = stop.state === "todo" ? color : "#0f172a";
        g.font = "700 11px system-ui, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(String(stop.n), q.x, q.y + 0.5);
        g.textAlign = "start";
        hits.push({ kind: "place", x: q.x, y: q.y, r: 12, label: stop.place.label, rows: [one] });
      }
      // 浮卡：当前位置先放（最要紧），再按顺序放其他站
      const order = shown.map((_, i) => i).sort((a, b) => Number(shown[b]!.stop.state === "current") - Number(shown[a]!.stop.state === "current"));
      for (const i of order) {
        if (crowdSet.has(i) && i !== lead) continue;
        const { stop, q } = shown[i]!;
        const stale = stop.state === "current" && one.stale;
        const title = `${stop.n} · ${stop.place.label}${crowd.length > 1 && i === lead ? ` 等 ${crowd.length} 站` : ""}`;
        const sub = stale
          ? `${stamp(one.lastEventAt)} · ${quietText(one.lastEventAt, Date.now())}`
          : stop.state === "todo"
            ? "目的地 · 还没到"
            : stop.lastAt
              ? stamp(stop.lastAt)
              : "";
        g.font = '600 12px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
        const tw = g.measureText(title).width;
        g.font = '500 11px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
        const sw = sub ? g.measureText(sub).width : 0;
        const size = { w: Math.ceil(Math.max(tw, sw)) + 16, h: sub ? 38 : 22 };
        const box = placeCard(q, size, taken, { w, h });
        if (!box) continue;
        taken.push(box);
        const end = leaderEnd(q, box);
        g.save();
        g.strokeStyle = stale ? "rgba(239, 68, 68, 0.85)" : "rgba(148, 163, 184, 0.75)";
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(q.x, q.y);
        g.lineTo(end.x, end.y);
        g.stroke();
        g.fillStyle = stale ? "rgba(127, 29, 29, 0.92)" : "rgba(9, 17, 28, 0.88)";
        g.strokeStyle = stale ? STALE : "rgba(148, 163, 184, 0.45)";
        g.beginPath();
        g.roundRect(box.x, box.y, box.w, box.h, 5);
        g.fill();
        g.stroke();
        g.textBaseline = "middle";
        g.font = '600 12px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
        g.fillStyle = "#f1f5f9";
        g.fillText(title, box.x + 8, box.y + 11.5);
        if (sub) {
          g.font = '500 11px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
          g.fillStyle = stale ? "#fecaca" : "#cbd5e1";
          g.fillText(sub, box.x + 8, box.y + 27.5);
        }
        g.restore();
      }
      if (mag) drawMagnifier(g, mag, crowd.map((i) => shown[i]!.stop), sts, color, one.stale);
    } else {
      // 全部包裹：按轨迹里报过的地点连（走过的实线），再接目的地（虚线）
      let plan = planRef.current;
      if (!plan || plan.list !== list || plan.sel !== (sel ?? null)) planRef.current = plan = buildOverviewPlan(list, sel ?? null);
      for (const x of plan.segs) x.pts = arc(x.a, x.b, x.color, { width: x.width, alpha: 1 - (1 - x.alpha) ** x.n, dashed: x.dashed });
      for (const l of plan.lines) {
        const pts: [number, number][] = [];
        for (const x of l.segs) pts.push(...x.pts);
        if (pts.length > 1) hits.push({ kind: "line", pts, row: l.row });
      }
      for (const f of plan.flows) {
        const pts: [number, number][] = [];
        for (const x of f.segs) pts.push(...x.pts);
        if (pts.length > 1) flows.push({ pts, color: f.color, alpha: f.alpha, n: f.n });
      }
      flowDots();
      type G = { label: string; lat: number; lon: number; rows: MapRow[] };
      const group = (pick: (r: MapRow) => string | null) => {
        const m = new Map<string, G>();
        for (const r of list) {
          const p = placeByKey(pick(r));
          if (!p) continue;
          const x = m.get(p.key) || { label: p.label, lat: p.lat, lon: p.lon, rows: [] };
          x.rows.push(r);
          m.set(p.key, x);
        }
        return [...m.values()].sort((a, b) => b.rows.length - a.rows.length);
      };
      if (lay.dest)
        for (const x of group((r) => r.dest)) {
          const q = P(x.lat, x.lon);
          if (!q.vis) continue;
          g.fillStyle = "#f8fafc";
          g.strokeStyle = "#0f172a";
          g.lineWidth = 1.5;
          g.beginPath();
          g.roundRect(q.x - 5, q.y - 5, 10, 10, 2);
          g.fill();
          g.stroke();
          label(q.x, q.y, `${x.label} · ${x.rows.length}`, true);
          hits.push({ kind: "place", x: q.x, y: q.y, r: 10, label: `目的地 ${x.label}`, rows: x.rows });
        }
      if (lay.origin)
        for (const x of group((r) => r.origin)) {
          const q = P(x.lat, x.lon);
          if (!q.vis) continue;
          g.strokeStyle = "#e2e8f0";
          g.fillStyle = "rgba(15, 23, 42, 0.85)";
          g.lineWidth = 2;
          g.beginPath();
          g.arc(q.x, q.y, 5, 0, Math.PI * 2);
          g.fill();
          g.stroke();
          label(q.x, q.y, `${x.label} · ${x.rows.length}`);
          hits.push({ kind: "place", x: q.x, y: q.y, r: 9, label: `起运地 ${x.label}`, rows: x.rows });
        }
      if (lay.current)
        for (const x of group((r) => r.current)) {
          const q = P(x.lat, x.lon);
          if (!q.vis) continue;
          const stale = x.rows.some((r) => r.stale);
          if (stale) pulseRing(q.x, q.y);
          const isSel = sel != null && x.rows.some((r) => r.packageId === sel);
          const rad = Math.min(12, 6 + x.rows.length);
          g.fillStyle = GLOBE_TONE[toneOf(x.rows[0]!)] || GLOBE_TONE.intl!;
          g.strokeStyle = isSel ? "#ffffff" : "#0f172a";
          g.lineWidth = isSel ? 3 : 2;
          g.beginPath();
          g.arc(q.x, q.y, rad, 0, Math.PI * 2);
          g.fill();
          g.stroke();
          if (x.rows.length > 1) {
            g.fillStyle = "#0f172a";
            g.font = "700 10px system-ui, sans-serif";
            g.textAlign = "center";
            g.textBaseline = "middle";
            g.fillText(String(x.rows.length), q.x, q.y + 0.5);
            g.textAlign = "start";
          }
          hits.push({ kind: "place", x: q.x, y: q.y, r: rad + 4, label: x.label, rows: x.rows });
        }
    }
    s.hits = hits;
  }

  /**
   * 放大镜（Stitch 3d_6「宁波湾放大」）：几站在屏幕上挤在一起时，右下角画一个圆，
   * 以它们为中心局部放大（底图直接从卫星图上取，按位置缓存），画出这几站和之间的线。
   */
  function drawMagnifier(
    g: CanvasRenderingContext2D,
    mag: { x: number; y: number; r: number },
    group: RouteStop[],
    all: RouteStop[],
    color: string,
    stale: boolean,
  ) {
    const s = st.current;
    const tex = s.tex;
    if (!tex || !group.length) return;
    const clat = group.reduce((n, x) => n + x.place.lat, 0) / group.length;
    const clon = group.reduce((n, x) => n + x.place.lon, 0) / group.length;
    const cosc = Math.max(0.2, Math.cos(clat * DEG));
    const far = Math.max(0.06, ...group.map((x) => Math.hypot(x.place.lat - clat, (x.place.lon - clon) * cosc)));
    const k = (mag.r * 0.6) / far; // 每度多少像素
    const L = (lat: number, lon: number) => ({ x: mag.x + (lon - clon) * cosc * k, y: mag.y - (lat - clat) * k });
    const d = mag.r * 2;
    const key = `${clat.toFixed(3)}|${clon.toFixed(3)}|${k.toFixed(2)}|${d}`;
    if (!s.inset || s.inset.key !== key) {
      // 从卫星图上裁这一块，交给浏览器平滑放大（逐像素取会是马赛克）
      const c = document.createElement("canvas");
      c.width = d * 2;
      c.height = d * 2;
      const cg = c.getContext("2d")!;
      cg.imageSmoothingEnabled = true;
      cg.imageSmoothingQuality = "high";
      const spanLon = d / (k * cosc);
      const spanLat = d / k;
      const sx = ((clon - spanLon / 2 + 180) / 360) * tex.w;
      const sy = ((90 - (clat + spanLat / 2)) / 180) * tex.h;
      const sw = (spanLon / 360) * tex.w;
      const sh = (spanLat / 180) * tex.h;
      cg.filter = "brightness(1.18) saturate(1.1)";
      cg.drawImage(tex.canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
      // 跨过 180° 经线时补上另一边
      if (sx < 0) cg.drawImage(tex.canvas, sx + tex.w, sy, sw, sh, 0, 0, c.width, c.height);
      if (sx + sw > tex.w) cg.drawImage(tex.canvas, sx - tex.w, sy, sw, sh, 0, 0, c.width, c.height);
      s.inset = { key, img: c };
    }
    g.save();
    g.shadowColor = "rgba(0, 0, 0, 0.5)";
    g.shadowBlur = 14;
    g.fillStyle = "#0a1e34";
    g.beginPath();
    g.arc(mag.x, mag.y, mag.r, 0, Math.PI * 2);
    g.fill();
    g.restore();
    g.save();
    g.beginPath();
    g.arc(mag.x, mag.y, mag.r, 0, Math.PI * 2);
    g.clip();
    g.imageSmoothingEnabled = true;
    g.drawImage(s.inset.img, mag.x - mag.r, mag.y - mag.r, d, d);
    g.lineCap = "round";
    for (let i = 1; i < all.length; i++) {
      const a = L(all[i - 1]!.place.lat, all[i - 1]!.place.lon);
      const b = L(all[i]!.place.lat, all[i]!.place.lon);
      g.strokeStyle = color;
      g.lineWidth = 2.4;
      g.setLineDash(all[i]!.state === "todo" ? [4, 3] : []);
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    g.setLineDash([]);
    for (const stop of group) {
      const q = L(stop.place.lat, stop.place.lon);
      if (stop.state === "current" && stale) {
        g.strokeStyle = STALE;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(q.x, q.y, 10, 0, Math.PI * 2);
        g.stroke();
      }
      g.fillStyle = stop.state === "todo" ? "#0b1622" : stop.state === "current" ? GLOBE_TONE.customs! : GLOBE_TONE.intl!;
      g.strokeStyle = stop.state === "todo" ? color : "#ffffff";
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(q.x, q.y, 7, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = stop.state === "todo" ? color : "#0f172a";
      g.font = "700 10px system-ui, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(String(stop.n), q.x, q.y + 0.5);
      g.textAlign = "start";
      g.font = '600 10px system-ui, "Microsoft YaHei", sans-serif';
      g.fillStyle = stop.state === "current" && stale ? "#fecaca" : "#e2e8f0";
      g.shadowColor = "rgba(0, 0, 0, 0.8)";
      g.shadowBlur = 3;
      g.fillText(stop.place.label, q.x + 10, q.y - 9);
      g.shadowBlur = 0;
    }
    g.restore();
    g.save();
    g.strokeStyle = "rgba(148, 163, 184, 0.6)";
    g.lineWidth = 1;
    g.beginPath();
    g.arc(mag.x, mag.y, mag.r, 0, Math.PI * 2);
    g.stroke();
    const chip = `${group[0]!.place.label} 附近放大`;
    g.font = '600 10px system-ui, "Microsoft YaHei", sans-serif';
    const cw = g.measureText(chip).width + 14;
    g.fillStyle = "rgba(9, 17, 28, 0.88)";
    g.beginPath();
    g.roundRect(mag.x - cw / 2, mag.y - mag.r - 9, cw, 18, 9);
    g.fill();
    g.fillStyle = "#cbd5e1";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(chip, mag.x, mag.y - mag.r);
    g.restore();
  }

  function hitAt(x: number, y: number): Hit | null {
    const hits = st.current.hits;
    // 地点优先（后画的在上面）
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i]!;
      if (h.kind === "place" && Math.hypot(x - h.x, y - h.y) <= h.r) return h;
    }
    let best: Hit | null = null;
    let bestD = 7;
    for (const h of hits) {
      if (h.kind !== "line") continue;
      for (let i = 1; i < h.pts.length; i++) {
        const d = distToSegment(x, y, h.pts[i - 1]![0], h.pts[i - 1]![1], h.pts[i]![0], h.pts[i]![1]);
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
    }
    return best;
  }

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width };
  };

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = st.current;
    s.fly = null;
    s.vel = { lon: 0, lat: 0 };
    s.drag = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, lastT: performance.now(), moved: false, id: e.pointerId };
    s.idleUntil = performance.now() + 6000;
  }
  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = st.current;
    const d = s.drag;
    const c = canvasRef.current!;
    if (!d) {
      const p = local(e);
      c.style.cursor = hitAt(p.x, p.y) ? "pointer" : "grab";
      return;
    }
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    if (!d.moved) c.setPointerCapture(e.pointerId);
    d.moved = true;
    c.style.cursor = "grabbing";
    const { R } = geometry();
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    const dLon = -dx / R / DEG;
    const dLat = dy / R / DEG;
    s.cam = { ...s.cam, lon: wrapLon(s.cam.lon + dLon), lat: clampLat(s.cam.lat + dLat) };
    const t = performance.now();
    const dt = Math.max(8, t - d.lastT);
    // 每帧（约 16ms）的速度，松手后接着滑
    s.vel = { lon: (dLon * 16) / dt, lat: (dLat * 16) / dt };
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.lastT = t;
    s.dirty = true;
  }
  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = st.current;
    const d = s.drag;
    s.drag = null;
    const c = canvasRef.current!;
    c.style.cursor = "grab";
    if (!d) return;
    if (d.moved) {
      c.releasePointerCapture?.(e.pointerId);
      if (performance.now() - d.lastT > 80) s.vel = { lon: 0, lat: 0 };
      return;
    }
    const p = local(e);
    const h = hitAt(p.x, p.y);
    if (!h) {
      onBackground();
      return;
    }
    if (h.kind === "line") onPick({ label: h.row.name, rows: [h.row], fx: p.x / p.w });
    else onPick({ label: h.label, rows: h.rows, fx: p.x / p.w });
  }

  // 滚轮缩放（passive: false 才能不让页面跟着滚）
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = st.current;
      s.fly = null;
      s.zoomTo = clampZoom(s.zoomTo * (e.deltaY > 0 ? 1 / 1.15 : 1.15));
      s.idleUntil = performance.now() + 6000;
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, []);

  function onKeyDown(e: React.KeyboardEvent<HTMLCanvasElement>) {
    const s = st.current;
    const step = 10 / s.cam.zoom;
    const nudge = (lat: number, lon: number) => {
      s.fly = null;
      s.cam = { ...s.cam, lat: clampLat(s.cam.lat + lat), lon: wrapLon(s.cam.lon + lon) };
      s.idleUntil = performance.now() + 6000;
      s.dirty = true;
    };
    if (e.key === "ArrowLeft") nudge(0, -step);
    else if (e.key === "ArrowRight") nudge(0, step);
    else if (e.key === "ArrowUp") nudge(step, 0);
    else if (e.key === "ArrowDown") nudge(-step, 0);
    else if (e.key === "+" || e.key === "=") s.zoomTo = clampZoom(s.zoomTo * 1.25);
    else if (e.key === "-" || e.key === "_") s.zoomTo = clampZoom(s.zoomTo / 1.25);
    else if (e.key === "0" || e.key === "Home") flyTo(HOME);
    else return;
    e.preventDefault();
  }

  const zoomBy = (k: number) => {
    const s = st.current;
    s.fly = null;
    s.zoomTo = clampZoom(s.zoomTo * k);
    s.idleUntil = performance.now() + 6000;
  };

  const toggleFull = () => {
    const host = wrapRef.current?.closest(".tm-map") as HTMLElement | null;
    if (!host) return;
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void host.requestFullscreen?.().catch(() => undefined);
  };

  return (
    <div ref={wrapRef} className="tm-globe" data-full={full ? "true" : undefined}>
      <canvas
        ref={canvasRef}
        className="tm-globe-canvas"
        tabIndex={0}
        role="img"
        aria-label="3D 地球：拖动旋转，滚轮或 +/- 缩放，方向键转动，0 复位。包裹列表在右边。"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (st.current.drag = null)}
        onKeyDown={onKeyDown}
      />
      <span className="tm-globe-note">按轨迹里报过的地点依次连线；两地之间的弧线是示意</span>
      {failed ? (
        <p className="tm-globe-failed" role="alert">
          {failed}，请切回二维地图。
        </p>
      ) : null}
      <div className="tm-globe-tools" role="group" aria-label="地球操作">
        <button type="button" className="tm-globe-btn" aria-pressed={auto} onClick={() => setAuto((v) => !v)} title="空闲时慢慢转">
          自动旋转
        </button>
        <button type="button" className="tm-globe-btn" aria-pressed={cloudsOn} onClick={toggleClouds} title="稀薄的云层，慢慢向东漂（示意，不是实时云图）">
          云层
        </button>
        <button type="button" className="tm-globe-btn" onClick={() => flyTo(HOME)} title="飞回太平洋居中的全球视角">
          复位
        </button>
        <button type="button" className="tm-globe-btn" aria-pressed={full} onClick={toggleFull}>
          {full ? "退出全屏" : "全屏"}
        </button>
      </div>
      <div className="tm-globe-zoom" role="group" aria-label="缩放">
        <button type="button" className="tm-globe-btn" aria-label="放大" onClick={() => zoomBy(1.25)}>
          ＋
        </button>
        <span className="tm-globe-zoom-pct" aria-live="polite">
          {zoomPct}%
        </span>
        <button type="button" className="tm-globe-btn" aria-label="缩小" onClick={() => zoomBy(1 / 1.25)}>
          －
        </button>
      </div>
    </div>
  );
}
