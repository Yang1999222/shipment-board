import { boardFetch } from "./boardFetch.ts";
import { overdueDays, overdueText } from "../../shared/domain/arrival.ts";
import { shanghaiToday } from "./etaApi.ts";
import { packageLight, staleText, type PackageLight, type PackagePhase } from "../../shared/domain/packageLight.ts";
import { shipmentLight } from "./shipmentLight.ts";
import { placeByKey, setCustomPlaces, type CustomPlace, type Place } from "../domain/places.ts";
import { project } from "../domain/worldMap.ts";
import type { Shipment } from "../types.ts";

/** v2.22.0 运输地图。和 server/services/transitMap.ts 对应；pickup（待取件）只有运单卡认得出，服务端不给。 */
export type MapPhase = "inbound" | "warehouse" | "intl" | "customs" | "domestic" | "pickup";

export const MAP_PHASES: { key: MapPhase; label: string }[] = [
  { key: "inbound", label: "待入仓" },
  { key: "warehouse", label: "已入仓" },
  { key: "intl", label: "国际运输" },
  { key: "customs", label: "清关中" },
  { key: "domestic", label: "国内派送" },
  { key: "pickup", label: "待取件" },
];
export const MAP_PHASE_LABEL = Object.fromEntries(MAP_PHASES.map((p) => [p.key, p.label])) as Record<MapPhase, string>;

export type MapNode = { place: string; label: string; firstAt: string | null; lastAt: string | null; summary: string | null };

export type MapPackage = {
  packageId: string;
  orderId: string | null;
  trackingNo: string | null;
  carrier: string | null;
  stage: string;
  phase: MapPhase;
  forwarded: boolean;
  originName: string | null;
  origin: string | null;
  current: string | null;
  destination: string | null;
  nodes: MapNode[];
  lastEventAt: string | null;
  lastSummary: string | null;
  eta: string | null;
  etaFrom: string | null;
  etaTo: string | null;
};

export type MapEvent = { packageId: string; at: string; summary: string; place: string | null };

export type TransitMapView = {
  ok: true;
  packages: MapPackage[];
  recent: MapEvent[];
  todayEvents: number;
  usualDestination: string | null;
  /** v2.23.0 用户加的地名 */
  customPlaces?: CustomPlace[];
  generatedAt: string;
};

export const transitMapKey = ["transit-map"] as const;

export async function fetchTransitMap(): Promise<TransitMapView> {
  const res = await boardFetch("/api/transit-map", { cache: "no-store" });
  const data = (await res.json().catch(() => null)) as (TransitMapView & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || `服务端返回 ${res.status}`);
  return data;
}

/** 地图上的一票：服务端的位置 + 看板里的名字、阶段、状态灯。 */
export type MapRow = MapPackage & {
  pageId: string | null;
  name: string;
  tail: string;
  stale: boolean;
  /** 状态灯；线和标记也用它的颜色，标签用它的字 */
  light: PackageLight;
  /** 地图上的目的地（运输段上的，或者「收货城市」） */
  dest: string | null;
};

const tail4 = (s: string | null | undefined) => {
  const t = String(s || "").replace(/\s+/g, "");
  return t.length > 4 ? t.slice(-4) : t;
};

/** 运单卡的阶段在地图上叫什么；签收、取消了的不在地图上（列表比地图先刷新时会碰到） */
const PHASE_ON_MAP: Record<PackagePhase, MapPhase | null> = {
  awaiting_inbound: "inbound",
  at_warehouse: "warehouse",
  intl_transit: "intl",
  customs: "customs",
  domestic: "domestic",
  awaiting_pickup: "pickup",
  delivered: null,
  cancelled: null,
};

/**
 * 阶段和灯照运单卡的走，和清单、详情一样；没有运单卡的照服务端的。
 * 只有一处不同：卡片是国际运输、服务端认出还没到转运仓的，字写「待入仓」（好筛），灯还是蓝的。
 */
function phaseAndLight(p: MapPackage, s: Shipment | undefined, nowMs: number): { phase: MapPhase; light: PackageLight } {
  const light = s
    ? shipmentLight(s, nowMs)
    : packageLight({ stage: p.stage, trackingNo: p.trackingNo, latest: p.lastSummary, lastEventAt: p.lastEventAt }, nowMs);
  if (light.phase === "delivered" || light.phase === "cancelled") return { phase: p.phase, light };
  const own = s ? PHASE_ON_MAP[light.phase] : null;
  const phase = own && !(own === "intl" && p.phase === "inbound") ? own : p.phase;
  const label = MAP_PHASE_LABEL[phase];
  if (label === light.label) return { phase, light };
  const text = light.staleHours == null ? label : `${label} · ${staleText(light.staleHours)}`;
  return { phase, light: { ...light, label, text, title: text } };
}

export function joinRows(view: TransitMapView | undefined, shipments: Shipment[], fallbackDest: string | null, nowMs = Date.now()): MapRow[] {
  if (!view) return [];
  // 用户加的新地点要先装进地名表，placeByKey 才认得 custom-… 的 key
  setCustomPlaces(view.customPlaces || []);
  const byPkg = new Map<string, Shipment>();
  for (const s of shipments) if (s.serverPackageId && !byPkg.has(s.serverPackageId)) byPkg.set(s.serverPackageId, s);
  return view.packages.map((p) => {
    const s = byPkg.get(p.packageId);
    const { phase, light } = phaseAndLight(p, s, nowMs);
    return {
      ...p,
      phase,
      light,
      pageId: s ? s.pageId || s.id : null,
      name: (s?.name || s?.item || p.trackingNo || "未命名包裹").trim(),
      tail: tail4(p.trackingNo || s?.trackingNo),
      stale: light.staleHours != null,
      dest: p.destination || fallbackDest,
    };
  });
}

export type MapFilters = { phase: MapPhase | "all"; carrier: string; origin: string };
export const NO_FILTERS: MapFilters = { phase: "all", carrier: "", origin: "" };

export const originText = (r: MapPackage) => r.originName || placeByKey(r.origin)?.label || "";

export function filterRows(rows: MapRow[], f: MapFilters): MapRow[] {
  return rows.filter(
    (r) => (f.phase === "all" || r.phase === f.phase) && (!f.carrier || r.carrier === f.carrier) && (!f.origin || originText(r) === f.origin),
  );
}

export function filterOptions(rows: MapRow[]): { carriers: string[]; origins: string[] } {
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh"));
  return { carriers: uniq(rows.map((r) => r.carrier || "")), origins: uniq(rows.map(originText)) };
}

/** 这周日（上海时间）。 */
export function weekEnd(nowMs = Date.now()): string {
  const today = new Date(new Date(nowMs).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }) + "T00:00:00Z");
  const dow = today.getUTCDay(); // 0 = 周日
  const add = dow === 0 ? 0 : 7 - dow;
  return new Date(today.getTime() + add * 86_400_000).toISOString().slice(0, 10);
}

export function mapMetrics(rows: MapRow[], view: TransitMapView | undefined, nowMs = Date.now()) {
  const today = new Date(nowMs).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const end = weekEnd(nowMs);
  return {
    inTransit: rows.length,
    todayEvents: view?.todayEvents ?? 0,
    stale: rows.filter((r) => r.stale).length,
    thisWeek: rows.filter((r) => r.eta && r.eta >= today && r.eta <= end).length,
  };
}

/** 状态分布（只列有的；百分比加起来 100）。 */
export function phaseDistribution(rows: MapRow[]): { key: MapPhase; label: string; n: number; pct: number }[] {
  const total = rows.length;
  if (!total) return [];
  const list = MAP_PHASES.map((p) => ({ ...p, n: rows.filter((r) => r.phase === p.key).length, pct: 0 })).filter((p) => p.n);
  let left = 100;
  list.forEach((p, i) => {
    p.pct = i === list.length - 1 ? +left.toFixed(1) : +((p.n / total) * 100).toFixed(1);
    left -= p.pct;
  });
  return list;
}

export type PlaceGroup = { key: string; label: string; x: number; y: number; rows: MapRow[] };

/** 按某一层（起运地 / 当前位置 / 目的地）把包裹归到地名上。 */
export function groupByPlace(rows: MapRow[], layer: "origin" | "current" | "dest"): PlaceGroup[] {
  const map = new Map<string, PlaceGroup>();
  for (const r of rows) {
    const key = layer === "origin" ? r.origin : layer === "current" ? r.current : r.dest;
    const p = placeByKey(key);
    if (!p) continue;
    const g = map.get(p.key) || { key: p.key, label: p.label, ...project(p.lat, p.lon), rows: [] };
    g.rows.push(r);
    map.set(p.key, g);
  }
  return [...map.values()].sort((a, b) => b.rows.length - a.rows.length);
}

/** 地图上画不出来的（当前位置认不出）。 */
export const unknownRows = (rows: MapRow[]) => rows.filter((r) => !placeByKey(r.current));

export type RouteStop = {
  n: number;
  place: Place;
  x: number;
  y: number;
  /** done = 走过；current = 现在在这；todo = 还没到（目的地） */
  state: "done" | "current" | "todo";
  firstAt: string | null;
  lastAt: string | null;
  summary: string | null;
};

/**
 * v2.51.0 总览里一票的线：按轨迹里报过的地点依次连（起运地 → … → 当前位置，走过的），
 * 再接没到的目的地。认不出的地点跳过，相邻重复的合并。
 */
export function overviewPath(r: Pick<MapRow, "origin" | "nodes" | "current" | "dest">): { done: Place[]; dest: Place | null } {
  const done: Place[] = [];
  const push = (key: string | null | undefined) => {
    const p = placeByKey(key ?? null);
    if (p && done[done.length - 1]?.key !== p.key) done.push(p);
  };
  push(r.origin);
  for (const n of r.nodes) push(n.place);
  push(r.current);
  const d = placeByKey(r.dest);
  return { done, dest: d && d.key !== done[done.length - 1]?.key ? d : null };
}

/** 单包裹路线：经过的地方编号，最后接上没到的目的地。 */
export function routeStops(r: MapRow): RouteStop[] {
  const stops: RouteStop[] = [];
  r.nodes.forEach((n, i) => {
    const place = placeByKey(n.place);
    if (!place) return;
    stops.push({
      n: 0,
      place,
      ...project(place.lat, place.lon),
      state: i === r.nodes.length - 1 ? "current" : "done",
      firstAt: n.firstAt,
      lastAt: n.lastAt,
      summary: n.summary,
    });
  });
  const dest = placeByKey(r.dest);
  if (dest && stops[stops.length - 1]?.place.key !== dest.key) {
    stops.push({ n: 0, place: dest, ...project(dest.lat, dest.lon), state: "todo", firstAt: null, lastAt: null, summary: null });
  }
  stops.forEach((s, i) => (s.n = i + 1));
  return stops;
}

export function etaText(r: Pick<MapPackage, "eta" | "etaFrom" | "etaTo">, nowMs = Date.now()): string {
  const late = overdueDays(r.eta, shanghaiToday(nowMs));
  if (r.eta && late) return overdueText(r.eta, late, Boolean(r.etaFrom));
  if (r.etaFrom && r.etaTo && r.etaFrom !== r.etaTo) return `预计送达 ${shortDay(r.etaFrom)}–${shortDay(r.etaTo)}`;
  if (r.eta) return `预计送达 ${shortDay(r.eta)}`;
  return "预计送达待定";
}

export const shortDay = (iso: string) => {
  const [, m, d] = iso.slice(0, 10).split("-");
  return `${Number(m)}/${Number(d)}`;
};


/** 「MM-DD HH:mm」（上海时间）。 */
export function stamp(iso: string | null): string {
  if (!iso) return "";
  // v2.60.2：固定 +8 小时（上海无夏令时），不再每行新建格式器
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const s = new Date(ms + 8 * 3_600_000).toISOString();
  return `${s.slice(5, 10)} ${s.slice(11, 16)}`;
}

// ---- 这台电脑上记住的设置 ----
const KEY = "wuliu-transit-map-v1";
export type MapPrefs = { destination: string | null; layers: { origin: boolean; current: boolean; dest: boolean }; live: boolean };
export const DEFAULT_PREFS: MapPrefs = { destination: null, layers: { origin: true, current: true, dest: true }, live: true };

export function readMapPrefs(): MapPrefs {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || "null") as Partial<MapPrefs> | null;
    if (!raw) return DEFAULT_PREFS;
    return {
      destination: typeof raw.destination === "string" && placeByKey(raw.destination) ? raw.destination : null,
      layers: { ...DEFAULT_PREFS.layers, ...(raw.layers || {}) },
      live: raw.live !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeMapPrefs(p: MapPrefs) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

// ---- v2.23.0 认不出的地名 ----
export type PlaceWord = { word: string; packages: number; events: number; example: string; lastAt: string };
export type PlaceWordsReport = { ok: true; words: PlaceWord[]; unknownEvents: number; scanned: number; windowDays: number };

export const placeWordsKey = ["place-words"] as const;
export const customPlacesKey = ["custom-places"] as const;

async function json<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || `服务端返回 ${res.status}`);
  return data;
}

export async function fetchPlaceWords(): Promise<PlaceWordsReport> {
  return json(await boardFetch("/api/places/unknown", { cache: "no-store" }));
}

export async function fetchCustomPlaces(): Promise<CustomPlace[]> {
  return (await json<{ places: CustomPlace[] }>(await boardFetch("/api/places/custom", { cache: "no-store" }))).places;
}

export type CustomPlaceForm =
  | { alias: string; placeKey: string }
  | { alias: string; label: string; lat: number | string; lon: number | string; country: string }
  | { alias: string; ignored: true };

export async function saveCustomPlace(body: CustomPlaceForm): Promise<CustomPlace> {
  const res = await boardFetch("/api/places/custom", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await json<{ place: CustomPlace }>(res)).place;
}

export async function deleteCustomPlace(id: string): Promise<void> {
  await json(await boardFetch(`/api/places/custom/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

/** 已加的地名怎么写：→ 宁波 / 新地点（纬度, 经度）/ 不是地名。 */
export function customPlaceText(c: CustomPlace): string {
  if (c.ignored) return "不是地名";
  if (c.placeKey) return `→ ${placeByKey(c.placeKey)?.label || c.placeKey}`;
  return `新地点「${c.label || c.alias}」（${c.lat}, ${c.lon}）`;
}
