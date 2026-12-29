import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { PLACES, placeByKey } from "../domain/places.ts";
import {
  FULL_VIEW,
  LAND_PATHS,
  MAP_H,
  MAP_W,
  arcPath,
  clampView,
  fitView,
  labelWidth,
  layoutLabels,
  project,
  zoomView,
  type Box,
  type LabelReq,
  type ViewBox,
} from "../domain/worldMap.ts";
import { leaveFullscreen } from "../lib/pageHidden.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { combineLights, staleText } from "../../shared/domain/packageLight.ts";
import { useNow } from "../lib/useNow.ts";
import { StatusLight } from "../components/StatusLight.tsx";
import {
  MAP_PHASES,
  NO_FILTERS,
  etaText,
  fetchTransitMap,
  filterOptions,
  filterRows,
  groupByPlace,
  joinRows,
  mapMetrics,
  originText,
  phaseDistribution,
  readMapPrefs,
  routeStops,
  stamp,
  transitMapKey,
  unknownRows,
  writeMapPrefs,
  type MapFilters,
  type MapPrefs,
  type MapRow,
  type PlaceGroup,
  type RouteStop,
  type TransitMapView,
} from "../lib/transitMapApi.ts";
import { takeMapPackage } from "../lib/mapNav.ts";
import { PlaceWordsCard } from "../components/PlaceWordsCard.tsx";
import type { Shipment } from "../types.ts";
import { GlobeView } from "../components/GlobeView.tsx";
import { frame as frameGlobe, type Camera } from "../domain/globe.ts";
import { TrackZh } from "../components/TrackZh.tsx";

/** v2.45.0 二维地图 / 3D 地球（记在本机，默认 3D） */
type MapDim = "globe" | "flat";
const DIM_KEY = "wuliu-map-dim-v1";
function readDim(): MapDim {
  try {
    return window.localStorage.getItem(DIM_KEY) === "flat" ? "flat" : "globe";
  } catch {
    return "globe";
  }
}

const CN_CITIES = PLACES.filter((p) => p.country === "CN" && p.tier === 0);
const LIVE_MS = 30_000;

type Layer = keyof MapPrefs["layers"];
const LAYERS: { key: Layer; label: string }[] = [
  { key: "origin", label: "起运地" },
  { key: "current", label: "当前位置" },
  { key: "dest", label: "目的地" },
];

/** 线和标记的颜色：这票状态灯的颜色（停更红）。地图上的不闪。 */
const tone = (r: MapRow) => r.light.color;

const pt = (key: string | null) => {
  const p = placeByKey(key);
  return p ? project(p.lat, p.lon) : null;
};

/**
 * v2.22.0 运输地图（Stitch「运输地图」「运输地图 · 单包裹轨迹」）：在途包裹的起运地、当前位置、目的地画在
 * 看板自带的简图上（不连外网），右边是在途统计和最新物流；点一票可以看它一路经过的地方。
 */
export function TransitMapPage({
  apiOnline,
  shipments,
  onOpenShipment,
}: {
  apiOnline: boolean;
  shipments: Shipment[];
  onOpenShipment?: (pageId: string) => void;
}) {
  const [prefs, setPrefsState] = useState<MapPrefs>(readMapPrefs);
  const setPrefs = (p: MapPrefs) => {
    setPrefsState(p);
    writeMapPrefs(p);
  };
  const [filters, setFilters] = useState<MapFilters>(NO_FILTERS);
  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState<PlaceGroup | null>(null);
  const [single, setSingle] = useState<string | null>(() => takeMapPackage());
  const [view, setView] = useState<ViewBox>(FULL_VIEW);
  const [now, setNow] = useState(() => Date.now());
  const [dim, setDimState] = useState<MapDim>(readDim);
  const setDim = (d: MapDim) => {
    setDimState(d);
    setPicking(null);
    try {
      window.localStorage.setItem(DIM_KEY, d);
    } catch {
      /* 存不了就这次有效 */
    }
  };
  // 地图在屏幕上有多宽：标记和文字按屏幕像素画，缩放时不跟着变大变小
  const [pxW, setPxW] = useState(900);
  const u = view.w / Math.max(200, pxW);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(t);
  }, []);
  // 全屏看地图时打开详情或按后退：先退出全屏，不然地图藏起来只剩黑屏
  useEffect(() => () => leaveFullscreen(".tm-map"), []);

  const q = useQuery({
    queryKey: transitMapKey,
    queryFn: fetchTransitMap,
    enabled: apiOnline,
    refetchInterval: prefs.live ? LIVE_MS : false,
  });

  const fallbackDest = prefs.destination || q.data?.usualDestination || null;
  // 停更跟着时间走：数据没变也每分钟重算一次
  const minute = useNow();
  const rows = useMemo(() => joinRows(q.data, shipments, fallbackDest, minute), [q.data, shipments, fallbackDest, minute]);
  const shown = useMemo(() => filterRows(rows, filters), [rows, filters]);
  const opts = useMemo(() => filterOptions(rows), [rows]);
  const singleRow = single ? rows.find((r) => r.packageId === single) || null : null;
  const stops = useMemo(() => (singleRow ? routeStops(singleRow) : []), [singleRow]);

  // 打开、换筛选、进出单包裹时把要看的都框进来
  const fitPoints = useMemo(() => {
    if (single) return stops.map((s) => ({ x: s.x, y: s.y }));
    const pts: { x: number; y: number }[] = [];
    for (const r of shown) for (const k of [r.origin, r.current, r.dest]) {
      const p = pt(k);
      if (p) pts.push(p);
    }
    return pts;
  }, [single, stops, shown]);
  const fitKey = `${single || ""}|${filters.phase}|${filters.carrier}|${filters.origin}|${fallbackDest || ""}|${q.data ? 1 : 0}`;
  const lastFit = useRef("");
  useEffect(() => {
    if (!q.data || lastFit.current === fitKey) return;
    lastFit.current = fitKey;
    setView(fitView(fitPoints));
  }, [fitKey, fitPoints, q.data]);

  // v2.45.0 3D 地球的镜头：单包裹框住全程；选中一票飞到它现在的位置；否则框住筛出来的包裹
  const globeFocus = useMemo((): { key: string; cam: Camera } | null => {
    if (single) {
      return stops.length ? { key: `single:${single}:${stops.length}`, cam: frameGlobe(stops.map((x) => x.place)) } : null;
    }
    const sr = selected ? rows.find((r) => r.packageId === selected) : null;
    const sp = sr ? placeByKey(sr.current) : null;
    if (sp) return { key: `sel:${selected}`, cam: { lat: sp.lat, lon: sp.lon, zoom: 1.7 } };
    if (selected) return null;
    const pts: { lat: number; lon: number }[] = [];
    for (const r of shown)
      for (const k of [r.origin, r.current, r.dest]) {
        const p = placeByKey(k);
        if (p) pts.push(p);
      }
    return pts.length ? { key: `fit:${fitKey}`, cam: frameGlobe(pts) } : null;
  }, [single, stops, selected, rows, shown, fitKey]);

  const openSingle = (id: string) => {
    setSingle(id);
    setSelected(null);
    setPicking(null);
  };
  const backToAll = () => {
    setSingle(null);
    setSelected(single);
  };

  if (!apiOnline) {
    return (
      <div className="tm-page">
        <p className="tm-empty">运输地图要连上看板服务才能用。</p>
      </div>
    );
  }

  const updated = q.dataUpdatedAt ? Math.max(0, Math.round((now - q.dataUpdatedAt) / 1000)) : null;
  const liveText = updated == null ? "正在读取…" : `${prefs.live ? "实时" : "已暂停"} · ${updated < 5 ? "刚刚" : `${updated} 秒前`}更新`;
  const selectedRow = selected ? shown.find((r) => r.packageId === selected) || null : null;
  // 卡片放在离标记远的一边，别挡住它
  const sideFor = (x: number | undefined) => (x != null && (x - view.x) / view.w < 0.5 ? "right" : "left");
  // 3D 地球会把选中的飞到正中，卡片固定放右边
  const cardSide = dim === "globe" ? "right" : sideFor(selectedRow ? pt(selectedRow.current)?.x : undefined);

  return (
    <div className="tm-page">
      <section className="tm-bar" aria-label="地图筛选与实时状态">
        <div className="tm-bar-left">
          <div className="tm-dim" role="radiogroup" aria-label="地图样式">
            <button type="button" role="radio" aria-checked={dim === "flat"} onClick={() => setDim("flat")}>
              二维地图
            </button>
            <button type="button" role="radio" aria-checked={dim === "globe"} onClick={() => setDim("globe")}>
              3D 地球
            </button>
          </div>
          <h2>{single ? "运输地图 · 单包裹轨迹" : "运输地图"}</h2>
          {single && singleRow ? (
            <span className="tm-chip">
              {singleRow.name}
              {singleRow.tail ? ` · ${singleRow.tail}` : ""}
            </span>
          ) : null}
          {!single ? (
            <div className="tm-filters">
              <select aria-label="筛选状态" value={filters.phase} onChange={(e) => setFilters({ ...filters, phase: e.target.value as MapFilters["phase"] })}>
                <option value="all">状态：全部</option>
                {MAP_PHASES.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </select>
              <select aria-label="筛选承运商" value={filters.carrier} onChange={(e) => setFilters({ ...filters, carrier: e.target.value })}>
                <option value="">承运商：全部</option>
                {opts.carriers.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select aria-label="筛选起运地" value={filters.origin} onChange={(e) => setFilters({ ...filters, origin: e.target.value })}>
                <option value="">起运地：全部</option>
                {opts.origins.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                aria-label="收货城市"
                title="运输段上没写目的地的包裹，目的地画在这里"
                value={prefs.destination || ""}
                onChange={(e) => setPrefs({ ...prefs, destination: e.target.value || null })}
              >
                <option value="">收货城市：{q.data?.usualDestination ? `自动（${placeByKey(q.data.usualDestination)?.label}）` : "未设置"}</option>
                {CN_CITIES.map((p) => (
                  <option key={p.key} value={p.key}>
                    收货城市：{p.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
        <div className="tm-bar-right">
          <div className="tm-layers" role="group" aria-label="地图图层">
            {LAYERS.map((l) => (
              <button
                key={l.key}
                type="button"
                aria-pressed={prefs.layers[l.key]}
                disabled={Boolean(single)}
                onClick={() => setPrefs({ ...prefs, layers: { ...prefs.layers, [l.key]: !prefs.layers[l.key] } })}
              >
                {l.label}
              </button>
            ))}
          </div>
          <span className="tm-live" data-live={prefs.live ? "on" : "off"}>
            <span className="tm-live-dot" aria-hidden="true" />
            {liveText}
          </span>
          <button
            type="button"
            className="tm-icon-btn"
            title={prefs.live ? "暂停刷新" : "继续刷新"}
            aria-label={prefs.live ? "暂停刷新" : "继续刷新"}
            onClick={() => setPrefs({ ...prefs, live: !prefs.live })}
          >
            {prefs.live ? (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 3.5v9M11 3.5v9" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 3.5 12 8l-7 4.5z" />
              </svg>
            )}
          </button>
        </div>
      </section>

      {q.isError ? <p className="tm-empty">地图数据读不出来：{(q.error as Error).message}</p> : null}

      <div className="tm-split">
        <section className="tm-map" data-dim={dim} aria-label={single ? "单包裹轨迹地图" : "全球运输地图"}>
          {dim === "globe" ? (
            <GlobeView
              rows={shown}
              stops={stops}
              single={single ? singleRow : null}
              layers={prefs.layers}
              selected={selected}
              focus={globeFocus}
              onBackground={() => {
                setSelected(null);
                setPicking(null);
              }}
              onPick={(p) => {
                if (p.rows.length === 1) {
                  if (!single) setSelected(p.rows[0]!.packageId);
                  setPicking(null);
                } else {
                  // 弹层按点的位置放左边还是右边（sideFor 用的是二维坐标，这里换算一下）
                  setPicking({ key: p.label, label: p.label, x: view.x + p.fx * view.w, y: view.y, rows: p.rows });
                  setSelected(null);
                }
              }}
            />
          ) : (
            <MapCanvas
              view={view}
              setView={setView}
              onResize={setPxW}
              onBackground={() => {
                setSelected(null);
                setPicking(null);
              }}
            >
              {single ? (
                <RouteLayer stops={stops} row={singleRow} u={u} />
              ) : (
                <OverviewLayers
                  rows={shown}
                  layers={prefs.layers}
                  selected={selected}
                  u={u}
                  onPick={(g) => {
                    if (g.rows.length === 1) {
                      setSelected(g.rows[0]!.packageId);
                      setPicking(null);
                    } else {
                      setPicking(g);
                      setSelected(null);
                    }
                  }}
                />
              )}
            </MapCanvas>
          )}

          {!single && selectedRow ? (
            <PackageCard row={selectedRow} side={cardSide} now={now} onSingle={() => openSingle(selectedRow.packageId)} onOpen={onOpenShipment} onClose={() => setSelected(null)} />
          ) : null}
          {!single && picking ? (
            <div className="tm-pop" data-side={sideFor(picking.x)} role="dialog" aria-label={`${picking.label} 的包裹`}>
              <div className="tm-pop-head">
                <strong>
                  {picking.label} · {picking.rows.length} 票
                </strong>
                <button type="button" className="tm-x" aria-label="关闭" onClick={() => setPicking(null)}>
                  ×
                </button>
              </div>
              <ul className="tm-pick">
                {picking.rows.map((r) => (
                  <li key={r.packageId}>
                    <button type="button" onClick={() => (setSelected(r.packageId), setPicking(null))}>
                      <StatusLight light={r.light} />
                      <span className="tm-pick-name">
                        {r.name} <code>{r.tail}</code>
                      </span>
                      <span className="tm-pick-phase" data-stale={r.stale ? "true" : undefined}>
                        {r.light.text}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="tm-legend">
            {single ? (
              <>
                <span>
                  <span className="tm-leg-num">1</span>已经过
                </span>
                <span>
                  <span className="tm-leg-num" data-state="current" data-tone={singleRow ? tone(singleRow) : "gray"}>
                    {stops.find((s) => s.state === "current")?.n || "·"}
                  </span>
                  当前位置{singleRow?.stale ? "（停更）" : ""}
                </span>
                <span>
                  <span className="tm-leg-line" data-dashed="true" />
                  还没走的
                </span>
              </>
            ) : (
              <>
                <span>
                  <span className="tm-leg-origin" />
                  起运地
                </span>
                <span>
                  <span className="tm-leg-dest" />
                  目的地
                </span>
                <span>
                  <span className="tm-leg-line" data-tone="gray" />
                  待入仓
                </span>
                <span>
                  <span className="tm-leg-line" data-tone="purple" />
                  已入仓
                </span>
                <span>
                  <span className="tm-leg-line" data-tone="blue" />
                  国际运输、国内派送
                </span>
                <span>
                  <span className="tm-leg-line" data-tone="yellow" />
                  清关中、待取件
                </span>
                <span>
                  <span className="tm-leg-line" data-tone="red" />
                  停更
                </span>
                <span>
                  <span className="tm-leg-line" data-dashed="true" />
                  还没走的
                </span>
              </>
            )}
          </div>
          {dim === "flat" ? (
            <div className="tm-zoom">
              <div className="tm-zoom-pair">
                <button type="button" aria-label="放大" onClick={() => setView(zoomView(view, 0.7))}>
                  +
                </button>
                <button type="button" aria-label="缩小" onClick={() => setView(zoomView(view, 1 / 0.7))}>
                  −
                </button>
              </div>
              <button type="button" className="tm-fit" onClick={() => setView(fitView(fitPoints))}>
                适合全部
              </button>
            </div>
          ) : null}
        </section>

        {single ? (
          <SingleAside row={singleRow} stops={stops} onBack={backToAll} onOpen={onOpenShipment} />
        ) : (
          <OverviewAside
            rows={shown}
            all={rows}
            view={q.data}
            now={now}
            loading={q.isLoading}
            onSelect={(id) => {
              const r = shown.find((x) => x.packageId === id);
              if (r && placeByKey(r.current)) {
                setSelected(id);
                setPicking(null);
                const p = pt(r.current)!;
                if (p.x < view.x || p.x > view.x + view.w || p.y < view.y || p.y > view.y + view.h) {
                  setView(clampView({ ...view, x: p.x - view.w / 2, y: p.y - view.h / 2 }));
                }
              } else {
                const any = rows.find((x) => x.packageId === id);
                if (any?.pageId) onOpenShipment?.(any.pageId);
              }
            }}
            onOpen={onOpenShipment}
          />
        )}
      </div>
    </div>
  );
}

function MapCanvas({
  view,
  setView,
  onResize,
  onBackground,
  children,
}: {
  view: ViewBox;
  setView: (v: ViewBox) => void;
  onResize: (px: number) => void;
  onBackground: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; v: ViewBox; moved: boolean } | null>(null);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => onResize(el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [onResize]);

  // 滚轮缩放（要 passive: false 才能不让页面跟着滚）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = viewRef.current;
      const rect = el.getBoundingClientRect();
      const fx = (e.clientX - rect.left) / rect.width;
      const fy = (e.clientY - rect.top) / rect.height;
      const next = zoomView(v, e.deltaY > 0 ? 1.15 : 1 / 1.15);
      const mx = v.x + fx * v.w;
      const my = v.y + fy * v.h;
      setView(clampView({ ...next, x: mx - fx * next.w, y: my - fy * next.h }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setView]);

  const down = (e: ReactPointerEvent<SVGSVGElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, v: view, moved: false };
  };
  const move = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) ref.current?.setPointerCapture(e.pointerId);
    d.moved = true;
    const rect = ref.current!.getBoundingClientRect();
    const k = d.v.w / rect.width;
    setView(clampView({ ...d.v, x: d.v.x - dx * k, y: d.v.y - dy * k }));
  };
  const up = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) ref.current?.releasePointerCapture(e.pointerId);
    else if (e.target === ref.current || (e.target as Element).getAttribute?.("data-bg") != null) onBackground();
  };

  return (
    <svg
      ref={ref}
      className="tm-svg"
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="以太平洋为中心的运输示意地图"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (drag.current = null)}
    >
      <defs>
        <pattern id="tm-grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M 40 0 L 0 0 0 40" className="tm-grid-line" />
        </pattern>
      </defs>
      <rect data-bg="" x={-MAP_W} y={-MAP_H} width={MAP_W * 3} height={MAP_H * 3} className="tm-sea" />
      <rect data-bg="" width={MAP_W} height={MAP_H} fill="url(#tm-grid)" />
      {LAND_PATHS.map((l) => (
        <path key={l.name} data-bg="" d={l.d} className="tm-land" vectorEffect="non-scaling-stroke" />
      ))}
      {children}
    </svg>
  );
}

const LABEL_H = 20;

/** 标签（cx, cy 是中心）。 */
function Label({ cx, cy, text, u, strong }: { cx: number; cy: number; text: string; u: number; strong?: boolean }) {
  const fs = 11 * u;
  const w = labelWidth(text, u);
  const h = LABEL_H * u;
  return (
    <g className="tm-label" data-strong={strong ? "true" : undefined} pointerEvents="none">
      <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={4 * u} />
      <text x={cx} y={cy + fs * 0.36} fontSize={fs} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

function OverviewLayers({
  rows,
  layers,
  selected,
  u,
  onPick,
}: {
  rows: MapRow[];
  layers: MapPrefs["layers"];
  selected: string | null;
  u: number;
  onPick: (g: PlaceGroup) => void;
}) {
  const origins = useMemo(() => groupByPlace(rows, "origin"), [rows]);
  const dests = useMemo(() => groupByPlace(rows, "dest"), [rows]);
  // 几票在同一个地方：标记照最急的那票亮
  const currents = useMemo(() => groupByPlace(rows, "current").map((g) => ({ ...g, tone: combineLights(g.rows.map((r) => r.light)).color })), [rows]);
  const { origin: showOrigin, current: showCurrent, dest: showDest } = layers;
  const labels = useMemo(() => {
    const reqs: (LabelReq & { text: string })[] = [];
    const obstacles: Box[] = [];
    const sq = (x: number, y: number, r: number) => ({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
    if (showCurrent) for (const g of currents) obstacles.push(sq(g.x, g.y, 12 * u));
    if (showDest)
      for (const g of dests) {
        obstacles.push(sq(g.x, g.y, 6 * u));
        const text = `${g.label} · ${g.rows.length}`;
        reqs.push({ key: `d:${g.key}`, x: g.x, y: g.y, w: labelWidth(text, u), h: LABEL_H * u, gap: 14 * u, text });
      }
    if (showOrigin)
      for (const g of origins) {
        obstacles.push(sq(g.x, g.y, 7 * u));
        const names = [...new Set(g.rows.map(originText))];
        const text = `${names.length === 1 && names[0] ? names[0] : g.label} · ${g.rows.length}`;
        reqs.push({ key: `o:${g.key}`, x: g.x, y: g.y, w: labelWidth(text, u), h: LABEL_H * u, gap: 14 * u, text });
      }
    // 目的地先放（通常只有一两个，最要紧），起运地其次
    const pos = layoutLabels(reqs, obstacles);
    return reqs.flatMap((r) => {
      const p = pos.get(r.key);
      return p ? [{ key: r.key, text: r.text, ...p }] : [];
    });
  }, [origins, dests, currents, showOrigin, showCurrent, showDest, u]);
  const ordered = selected ? [...rows.filter((r) => r.packageId !== selected), ...rows.filter((r) => r.packageId === selected)] : rows;

  return (
    <>
      <g className="tm-routes">
        {ordered.map((r) => {
          const o = pt(r.origin);
          const c = pt(r.current);
          const d = pt(r.dest);
          const dim = selected != null && r.packageId !== selected;
          const sel = r.packageId === selected;
          const done = o && c && r.origin !== r.current ? arcPath(o, c) : null;
          const from = c || o;
          const todoKey = c ? r.current : r.origin;
          const todo = from && d && todoKey !== r.dest ? arcPath(from, d) : null;
          return (
            <g key={r.packageId} data-tone={tone(r)} data-dim={dim ? "true" : undefined} data-selected={sel ? "true" : undefined}>
              {done ? <path d={done} className="tm-route" vectorEffect="non-scaling-stroke" /> : null}
              {todo ? <path d={todo} className="tm-route" data-dashed="true" vectorEffect="non-scaling-stroke" /> : null}
            </g>
          );
        })}
      </g>
      {layers.origin ? (
        <g data-map-layer="origin">
          {origins.map((g) => (
            <circle key={g.key} cx={g.x} cy={g.y} r={6 * u} className="tm-origin">
              <title>{`起运地 ${g.label} · ${g.rows.length} 票`}</title>
            </circle>
          ))}
        </g>
      ) : null}
      {layers.dest ? (
        <g data-map-layer="dest">
          {dests.map((g) => (
            <rect key={g.key} x={g.x - 5 * u} y={g.y - 5 * u} width={10 * u} height={10 * u} rx={1.5 * u} className="tm-dest">
              <title>{`目的地 ${g.label} · ${g.rows.length} 票`}</title>
            </rect>
          ))}
        </g>
      ) : null}
      {layers.current ? (
        <g data-map-layer="current">
          {currents.map((g) => {
            const stale = g.rows.some((r) => r.stale);
            const sel = g.rows.some((r) => r.packageId === selected);
            const names = g.rows.map((r) => `${r.name}${r.tail ? ` ${r.tail}` : ""}`).join("、");
            return (
              <g
                key={g.key}
                className="tm-marker"
                data-tone={g.tone}
                data-selected={sel ? "true" : undefined}
                role="button"
                tabIndex={0}
                aria-label={`${g.label}：${g.rows.length} 票（${names}）`}
                onClick={() => onPick(g)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPick(g);
                  }
                }}
              >
                {stale || sel ? <circle cx={g.x} cy={g.y} r={16 * u} className="tm-halo" /> : null}
                <circle cx={g.x} cy={g.y} r={11 * u} className="tm-pin" />
                {g.rows.length > 1 ? (
                  <text x={g.x} y={g.y + 4 * u} fontSize={11 * u} textAnchor="middle" className="tm-pin-n">
                    {g.rows.length}
                  </text>
                ) : stale ? (
                  <text x={g.x} y={g.y + 4.2 * u} fontSize={12 * u} textAnchor="middle" className="tm-pin-n">
                    !
                  </text>
                ) : (
                  <rect x={g.x - 4 * u} y={g.y - 4 * u} width={8 * u} height={8 * u} rx={1 * u} className="tm-pin-box" />
                )}
              </g>
            );
          })}
        </g>
      ) : null}
      <g className="tm-labels">
        {labels.map((l) => (
          <Label key={l.key} cx={l.cx} cy={l.cy} text={l.text} u={u} />
        ))}
      </g>
    </>
  );
}

function RouteLayer({ stops, row, u }: { stops: RouteStop[]; row: MapRow | null; u: number }) {
  const labels = useMemo(() => {
    if (!row) return new Map<number, { cx: number; cy: number; text: string }>();
    const reqs: (LabelReq & { text: string })[] = stops.map((s) => {
      const text = `${s.n} · ${s.place.label}${s.state === "current" && row.stale ? "（停更）" : s.state === "todo" ? "（待到达）" : ""}`;
      return { key: String(s.n), x: s.x, y: s.y, w: labelWidth(text, u), h: LABEL_H * u, gap: 16 * u, text };
    });
    const obstacles = stops.map((s) => ({ x: s.x - 13 * u, y: s.y - 13 * u, w: 26 * u, h: 26 * u }));
    // 当前位置的先放
    const order = [...reqs].sort((a, b) => Number(stops[Number(b.key) - 1]?.state === "current") - Number(stops[Number(a.key) - 1]?.state === "current"));
    const pos = layoutLabels(order, obstacles);
    const out = new Map<number, { cx: number; cy: number; text: string }>();
    for (const r of reqs) {
      const p = pos.get(r.key);
      if (p) out.set(Number(r.key), { ...p, text: r.text });
    }
    return out;
  }, [stops, row, u]);
  if (!row) return null;
  return (
    <>
      <g className="tm-routes">
        {stops.slice(1).map((s, i) => {
          const a = stops[i]!;
          const into = s.state === "current";
          return (
            <path
              key={s.n}
              d={arcPath(a, s)}
              className="tm-route"
              data-tone={s.state === "todo" || into ? tone(row) : undefined}
              data-dashed={s.state === "todo" ? "true" : undefined}
              data-strong="true"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </g>
      {stops.map((s) => {
        const l = labels.get(s.n);
        return (
          <g key={s.n} className="tm-stop" data-state={s.state} data-tone={s.state === "current" ? tone(row) : undefined}>
            {s.state === "current" ? <circle cx={s.x} cy={s.y} r={18 * u} className="tm-halo" /> : null}
            {s.state === "todo" ? (
              <rect x={s.x - 8 * u} y={s.y - 8 * u} width={16 * u} height={16 * u} rx={3 * u} className="tm-stop-todo" vectorEffect="non-scaling-stroke" />
            ) : (
              <circle cx={s.x} cy={s.y} r={(s.state === "current" ? 12 : 11) * u} className="tm-pin" />
            )}
            <text x={s.x} y={s.y + 4 * u} fontSize={11 * u} textAnchor="middle" className="tm-pin-n">
              {s.n}
            </text>
            {l ? <Label cx={l.cx} cy={l.cy} text={l.text} u={u} strong={s.state === "current"} /> : <title>{s.place.label}</title>}
          </g>
        );
      })}
    </>
  );
}

function Avatar({ name }: { name: string }) {
  return (
    <span className="tm-avatar" aria-hidden="true">
      {Array.from(name.trim())[0] || "·"}
    </span>
  );
}

/** 灯 + 「清关中 · 停更 72 小时」 */
function StateTag({ row }: { row: MapRow }) {
  return (
    <span className="pk-state">
      <StatusLight light={row.light} />
      <span className="tm-badge" data-tone={tone(row)}>
        {row.light.text}
      </span>
    </span>
  );
}

function PackageCard({
  row,
  side,
  now,
  onSingle,
  onOpen,
  onClose,
}: {
  row: MapRow;
  side: "left" | "right";
  now: number;
  onSingle: () => void;
  onOpen?: (pageId: string) => void;
  onClose: () => void;
}) {
  const place = placeByKey(row.current);
  return (
    <div className="tm-pop" data-side={side} role="dialog" aria-label="选中包裹详情">
      <div className="tm-pop-head">
        <div className="tm-pop-who">
          <Avatar name={row.name} />
          <div>
            <strong>
              {row.name} {row.tail ? <code>{row.tail}</code> : null}
            </strong>
            <span>{place?.label || "位置未知"}</span>
          </div>
        </div>
        <button type="button" className="tm-x" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </div>
      <StateTag row={row} />
      <p className="tm-pop-last">
        {row.lastSummary || "还没有物流"}
        {row.lastEventAt ? ` · ${formatRelativeZh(row.lastEventAt, now)}` : ""}
      </p>
      <div className="tm-pop-foot">
        <span>{etaText(row)}</span>
        <span className="tm-pop-actions">
          <button type="button" className="tm-link" onClick={onSingle}>
            单包轨迹
          </button>
          {row.pageId ? (
            <button type="button" className="tm-link" data-strong="true" onClick={() => onOpen?.(row.pageId!)}>
              打开运单详情 ›
            </button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function OverviewAside({
  rows,
  all,
  view,
  now,
  loading,
  onSelect,
  onOpen,
}: {
  rows: MapRow[];
  all: MapRow[];
  view: TransitMapView | undefined;
  now: number;
  loading: boolean;
  onSelect: (packageId: string) => void;
  onOpen?: (pageId: string) => void;
}) {
  const m = mapMetrics(rows, view, now);
  const dist = phaseDistribution(rows);
  const unknown = unknownRows(rows);
  const byId = new Map(all.map((r) => [r.packageId, r]));
  return (
    <aside className="tm-aside" aria-label="实时看板">
      <div className="tm-metrics">
        <div>
          <span>在途</span>
          <strong>{m.inTransit}</strong>
        </div>
        <div>
          <span>今日新事件</span>
          <strong>{m.todayEvents}</strong>
        </div>
        <div data-warn={m.stale ? "true" : undefined}>
          <span>轨迹停更</span>
          <strong>{m.stale}</strong>
        </div>
        <div>
          <span>本周预计到达</span>
          <strong>{m.thisWeek}</strong>
        </div>
      </div>

      <section className="tm-card">
        <div className="tm-card-head">
          <h3>状态分布</h3>
          <span>共 {rows.length} 票</span>
        </div>
        {dist.length ? (
          <>
            <div className="tm-stack" role="img" aria-label={dist.map((d) => `${d.label} ${d.n}`).join("、")}>
              {dist.map((d) => (
                <div key={d.key} data-phase={d.key} style={{ width: `${d.pct}%` }} />
              ))}
            </div>
            <div className="tm-stack-legend">
              {dist.map((d) => (
                <span key={d.key}>
                  <span className="tm-dot" data-phase={d.key} />
                  {d.label} {d.n}
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="tm-muted">{loading ? "正在读取…" : "现在没有在途的包裹。"}</p>
        )}
      </section>

      <section className="tm-card">
        <div className="tm-card-head">
          <h3>实时动态</h3>
          <span>最新 {view?.recent.length || 0} 条</span>
        </div>
        <ul className="tm-feed">
          {(view?.recent || []).map((e, i) => {
            const r = byId.get(e.packageId);
            const fresh = now - Date.parse(e.at) < 10 * 60_000;
            return (
              <li key={`${e.packageId}-${e.at}-${i}`} data-fresh={fresh ? "true" : undefined}>
                <button type="button" onClick={() => onSelect(e.packageId)} disabled={!r && !all.length}>
                  <span className="tm-feed-time">{formatRelativeZh(e.at, now)}</span>
                  <Avatar name={r?.name || "?"} />
                  <span className="tm-feed-body">
                    <strong>
                      {r?.name || "已签收的包裹"} {r?.tail ? <code>{r.tail}</code> : null}
                    </strong>
                    <span>
                      {e.summary}
                      {e.place ? ` · ${placeByKey(e.place)?.label}` : ""}
                      <TrackZh text={e.summary} />
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {view && !view.recent.length ? <li className="tm-muted">还没有物流记录。</li> : null}
        </ul>
      </section>

      {unknown.length ? (
        <details className="tm-card tm-unknown">
          <summary>位置未知 {unknown.length} 票</summary>
          <p className="tm-muted">物流里认不出地名（或者还没有物流），地图上画不出来。</p>
          <ul>
            {unknown.map((r) => (
              <li key={r.packageId}>
                {r.pageId ? (
                  <button type="button" className="tm-link" onClick={() => onOpen?.(r.pageId!)}>
                    {r.name} {r.tail ? <code>{r.tail}</code> : null}
                  </button>
                ) : (
                  <span>{r.name}</span>
                )}
                <span className="tm-muted"> · {r.lastSummary || "还没有物流"}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <PlaceWordsCard />
    </aside>
  );
}

function SingleAside({
  row,
  stops,
  onBack,
  onOpen,
}: {
  row: MapRow | null;
  stops: RouteStop[];
  onBack: () => void;
  onOpen?: (pageId: string) => void;
}) {
  const back = (
    <button type="button" className="tm-link" onClick={onBack}>
      ← 返回全部包裹
    </button>
  );
  if (!row) {
    return (
      <aside className="tm-aside" aria-label="单包裹轨迹时间线">
        <div className="tm-card-head">{back}</div>
        <p className="tm-muted">这票已经签收、取消，或者不在途了。运输地图只画在途的包裹。</p>
      </aside>
    );
  }
  return (
    <aside className="tm-aside" aria-label="单包裹轨迹时间线">
      <div className="tm-card-head">
        {back}
        {row.trackingNo ? <code className="tm-muted">{row.trackingNo}</code> : null}
      </div>
      <div className="tm-card tm-summary">
        <div className="tm-pop-who">
          <Avatar name={row.name} />
          <div>
            <strong>{row.name}</strong>
            <span>{etaText(row)}</span>
          </div>
        </div>
        <StateTag row={row} />
      </div>
      <section className="tm-card">
        <div className="tm-card-head">
          <h3>轨迹时间线</h3>
          <span>{row.carrier || ""}</span>
        </div>
        {stops.length ? (
          <ol className="tm-timeline">
            {stops.map((s) => (
              <li key={s.n} data-state={s.state} data-tone={s.state === "current" ? tone(row) : undefined}>
                <span className="tm-tl-n">{s.n}</span>
                <div>
                  <div className="tm-tl-head">
                    <strong>
                      {s.place.label}
                      {s.state === "current" ? "（当前位置）" : s.state === "todo" ? "（待到达）" : ""}
                    </strong>
                    <span>{s.state === "todo" ? etaText(row).replace("预计送达", "预计") : stamp(s.lastAt || s.firstAt)}</span>
                  </div>
                  <span className="tm-tl-text">
                    {s.state === "todo"
                      ? row.destination
                        ? "运输段上写的目的地"
                        : "收货城市（可以在总览上方改）"
                      : s.summary || (s.n === 1 && row.originName ? `${row.originName}（起运仓）` : "")}
                    {s.state === "current" && row.light.staleHours != null ? `（${staleText(row.light.staleHours)}）` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="tm-muted">物流里还认不出地名，画不出路线。</p>
        )}
      </section>
      <div className="tm-aside-foot">
        <button type="button" className="tm-btn" onClick={onBack}>
          返回总览
        </button>
        {row.pageId ? (
          <button type="button" className="tm-btn" data-primary="true" onClick={() => onOpen?.(row.pageId!)}>
            打开运单详情 ›
          </button>
        ) : null}
      </div>
    </aside>
  );
}
