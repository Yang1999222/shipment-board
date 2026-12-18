/**
 * v2.57.0 世界时间（Stitch「主界面 · 世界时间」）：顶栏「配色」左边的时钟按钮，点开 420px 下拉面板。
 * 计算都在 lib/worldClock.ts；设置存浏览器本地。
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { fetchWarehouses, WAREHOUSES_KEY } from "../lib/warehousesApi.ts";
import {
  addCity,
  associations,
  BASE_CITY,
  baseText,
  CITIES,
  cityById,
  cityRow,
  DEFAULT_PREFS,
  loadPrefs,
  moveCity,
  removeCity,
  savePrefs,
  visibleCities,
  zoned,
  type ClockPrefs,
} from "../lib/worldClock.ts";

const HOURS = Array.from({ length: 25 }, (_, i) => i);
const pad = (n: number) => String(n).padStart(2, "0");

function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}
const ClockIcon = () => (
  <Svg>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 6v4l2.5 2" />
  </Svg>
);
const SunIcon = () => (
  <Svg>
    <circle cx="10" cy="10" r="3.2" />
    <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
  </Svg>
);
const MoonIcon = () => (
  <Svg>
    <path d="M15.5 12.5A6.5 6.5 0 0 1 7.5 4.5a6.5 6.5 0 1 0 8 8z" />
  </Svg>
);

export function WorldClock({ platforms = [] }: { platforms?: string[] }) {
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<ClockPrefs>(() => loadPrefs());
  const [now, setNow] = useState(() => Date.now());
  const [shift, setShift] = useState(0);
  const [panel, setPanel] = useState<null | "add" | "settings">(null);
  const [addQ, setAddQ] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const whs = useQuery({ queryKey: WAREHOUSES_KEY, queryFn: fetchWarehouses, staleTime: 60_000, enabled: open });

  // 每 15 秒走一次（顶栏显示到分钟）
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (panel) setPanel(null);
      else setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, panel]);

  const save = (p: ClockPrefs) => {
    setPrefs(p);
    savePrefs(p);
  };

  const assoc = useMemo(() => associations(whs.data ?? [], platforms), [whs.data, platforms]);
  const shown = visibleCities(prefs, assoc);
  const shownIds = shown.map((x) => x.id);
  const at = now + shift * 3_600_000;
  const pinned = cityById(prefs.pinned) ?? cityById(BASE_CITY)!;
  const pz = zoned(pinned.tz, now);
  const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][pz.wd];

  const toggle = () => {
    setOpen((v) => !v);
    setPanel(null);
    setShift(0);
  };

  const onRowKey = (e: ReactKeyboardEvent<HTMLLIElement>, id: string) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const i = shownIds.indexOf(id);
    const j = e.key === "ArrowUp" ? i - 1 : i + 1;
    if (j < 0 || j >= shownIds.length) return;
    save(moveCity(prefs, shownIds, id, shownIds[j]!));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-city="${id}"]`)?.focus());
  };

  const addable = CITIES.filter((c) => !shownIds.includes(c.id) && (!addQ.trim() || `${c.name}${c.region}${c.aliases.join(" ")}`.toLowerCase().includes(addQ.trim().toLowerCase())));

  return (
    <div className="world-clock" ref={wrapRef}>
      <button
        type="button"
        className="board-topbar-theme-chip world-clock-chip"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        title="世界时间"
        onClick={toggle}
      >
        <ClockIcon />
        <span className="world-clock-city">{pinned.name}</span>
        <span className="tabular-nums">
          {pad(pz.hh)}:{pad(pz.mm)}
        </span>
        <span className="world-clock-week">{week}</span>
        <span className="world-clock-chevron" aria-hidden="true">
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open ? (
        <section id={panelId} className="world-clock-panel" role="dialog" aria-label="世界时间">
          <header className="world-clock-head">
            <div className="world-clock-title">
              <h2>世界时间</h2>
              <div className="world-clock-head-actions">
                <button type="button" className="btn-ghost btn-sm" aria-expanded={panel === "add"} onClick={() => setPanel((p) => (p === "add" ? null : "add"))}>
                  + 添加城市
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  aria-label="世界时间设置"
                  title="设置"
                  aria-expanded={panel === "settings"}
                  onClick={() => setPanel((p) => (p === "settings" ? null : "settings"))}
                >
                  <Svg>
                    <circle cx="10" cy="10" r="2.5" />
                    <path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6" />
                  </Svg>
                </button>
              </div>
            </div>
            <p className="field-hint">{baseText(at)}</p>
          </header>

          {panel === "add" ? (
            <div className="world-clock-sub">
              <input autoFocus type="search" value={addQ} placeholder="搜城市或国家" aria-label="搜城市或国家" onChange={(e) => setAddQ(e.target.value)} />
              {addable.length ? (
                <ul className="world-clock-add">
                  {addable.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => {
                          save(addCity(prefs, c.id));
                          setAddQ("");
                        }}
                      >
                        {c.name}
                        <span className="field-hint">{c.region}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="field-hint">没有可添加的城市</p>
              )}
            </div>
          ) : null}

          {panel === "settings" ? (
            <div className="world-clock-sub world-clock-settings">
              <label>
                工作时间
                <select
                  value={prefs.work.start}
                  aria-label="上班时间"
                  onChange={(e) => {
                    const start = Number(e.target.value);
                    save({ ...prefs, work: { start, end: Math.max(prefs.work.end, start + 1) } });
                  }}
                >
                  {HOURS.slice(0, 24).map((h) => (
                    <option key={h} value={h}>
                      {pad(h)}:00
                    </option>
                  ))}
                </select>
                –
                <select
                  value={prefs.work.end}
                  aria-label="下班时间"
                  onChange={(e) => {
                    const end = Number(e.target.value);
                    save({ ...prefs, work: { start: Math.min(prefs.work.start, end - 1), end } });
                  }}
                >
                  {HOURS.slice(1).map((h) => (
                    <option key={h} value={h}>
                      {pad(h)}:00
                    </option>
                  ))}
                </select>
                <span className="field-hint">（当地时间，周一到周五；仓库按这个算开门）</span>
              </label>
              <label className="world-clock-check">
                <input type="checkbox" checked={prefs.auto} onChange={(e) => save({ ...prefs, auto: e.target.checked })} />
                自动加入转运仓、发货地所在城市
              </label>
              <button type="button" className="ai-link" onClick={() => save(DEFAULT_PREFS)}>
                恢复默认城市
              </button>
            </div>
          ) : null}

          <ul className="world-clock-list">
            {shown.map(({ id, auto }) => {
              const city = cityById(id)!;
              const a = assoc.get(id);
              const r = cityRow(city, at, { work: prefs.work, notes: a?.notes, warehouse: a?.warehouse || city.warehouse, auto });
              return (
                <li
                  key={id}
                  data-city={id}
                  tabIndex={0}
                  draggable
                  aria-label={`${city.name} ${r.time} ${r.date}，${r.diff}，${r.status.text}（Alt+上下方向键调整顺序）`}
                  className={dragId === id ? "is-dragging" : undefined}
                  onDragStart={(e) => {
                    setDragId(id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDragId(null)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragId) save(moveCity(prefs, shownIds, dragId, id));
                    setDragId(null);
                  }}
                  onKeyDown={(e) => onRowKey(e, id)}
                >
                  <span className="world-clock-icon" data-day={r.day} title={r.day ? "白天" : "夜晚"}>
                    {r.day ? <SunIcon /> : <MoonIcon />}
                  </span>
                  <span className="world-clock-name">
                    <strong>{city.name}</strong>
                    <span className="field-hint">
                      {city.region} {r.zone}
                      {r.dst ? " 夏令时" : ""}
                      {r.notes.length ? `（${r.notes.join("、")}）` : ""}
                      {auto ? <span className="world-clock-auto"> · 自动加入</span> : null}
                    </span>
                  </span>
                  <span className="world-clock-when">
                    <strong className="tabular-nums">{r.time}</strong>
                    <span className="field-hint tabular-nums" data-rel={r.dayRel}>
                      {r.date}
                      {r.dayRel ? <span className="world-clock-rel">{r.dayRel < 0 ? "前一天" : "后一天"}</span> : null}
                    </span>
                  </span>
                  <span className="world-clock-state">
                    <span className="world-clock-diff">{r.diff}</span>
                    <span className="world-clock-status" data-tone={r.status.tone}>
                      {r.status.text}
                    </span>
                  </span>
                  <span className="world-clock-actions">
                    <button
                      type="button"
                      className="ai-link"
                      disabled={prefs.pinned === id}
                      onClick={() => save({ ...prefs, pinned: id })}
                    >
                      {prefs.pinned === id ? "已在顶栏" : "置顶到顶栏"}
                    </button>
                    {r.base ? null : (
                      <button type="button" className="ai-link" onClick={() => save(removeCity(prefs, id))}>
                        删除
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>

          <footer className="world-clock-foot">
            <div className="world-clock-slider-head">
              <label htmlFor={`${panelId}-slider`}>拖动查看其它时刻</label>
              <span className="tabular-nums field-hint">{shift === 0 ? "现在" : `${shift > 0 ? "+" : "−"}${Math.abs(shift)} 小时`}</span>
              <button type="button" className="ai-link" disabled={shift === 0} onClick={() => setShift(0)}>
                回到当前
              </button>
            </div>
            <input id={`${panelId}-slider`} type="range" min={-12} max={12} step={1} value={shift} onChange={(e) => setShift(Number(e.target.value))} />
            <p className="field-hint">与包裹关联的城市会自动加入：转运仓、发货地 · 设置只存在这个浏览器</p>
          </footer>
        </section>
      ) : null}
    </div>
  );
}
