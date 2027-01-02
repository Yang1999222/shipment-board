import { useEffect, useMemo, useState, type FormEvent } from "react";
import { takeCalendarDay } from "../lib/calendarNav.ts";
import type { Shipment } from "../types.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import type { ApiReviewItem } from "../lib/reviewApi.ts";
import { createTask, type ApiTask } from "../lib/tasksApi.ts";
import type { BoardViewId } from "../lib/boardNav.ts";
import { CopyButton } from "../components/CopyButton.tsx";
import { GoogleCalendarSync } from "../components/GoogleCalendarSync.tsx";
import { TaskLinks } from "../components/TaskLinks.tsx";
import { fetchAllTaskLinks, type TaskLink } from "../lib/taskLinksApi.ts";
import { fetchGoogleStatus, type GoogleStatus } from "../lib/googleApi.ts";
import {
  CAL_KINDS,
  calendarIndexFor,
  dayHeading,
  daysInMonthWithItems,
  foldsPast,
  itemsOn,
  monthCounts,
  monthGrid,
  shiftMonth,
  shiftDay,
  weekCounts,
  weekDays,
  weekLabel,
  weekStart,
  type CalItem,
  type CalKind,
} from "../lib/calendarItems.ts";

const PREFS_KEY = "wuliu-calendar-v1";
const CELL_MAX = 3;
const PANEL_GROUP_MAX = 30;
const LIST_DAY_FIRST = 60;
/** 周视图每天先列几条（月视图是 3 条） */
const WEEK_CELL_MAX = 8;

type Mode = "month" | "week" | "list";
const MODES: { mode: Mode; label: string }[] = [
  { mode: "month", label: "月" },
  { mode: "week", label: "周" },
  { mode: "list", label: "列表" },
];

function loadPrefs(): { mode: Mode; kinds: CalKind[] } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") as { mode?: string; kinds?: string[] };
    const all = CAL_KINDS.map((k) => k.kind);
    const kinds = Array.isArray(raw.kinds) ? (raw.kinds.filter((k) => all.includes(k as CalKind)) as CalKind[]) : all;
    const mode: Mode = raw.mode === "list" || raw.mode === "week" ? raw.mode : "month";
    return { mode, kinds: kinds.length ? kinds : all };
  } catch {
    return { mode: "month", kinds: CAL_KINDS.map((k) => k.kind) };
  }
}

const KIND_ICON: Record<CalKind, string> = { eta: "▣", follow: "⏱", task: "☐", review: "✓", fee: "¥" };

/** 日历（v2.3.0，设计稿「日历 · 月视图 / 列表视图」）。 */
export function CalendarPage({
  shipments,
  tasks,
  reviewItems,
  orders,
  apiOnline,
  onOpenShipment,
  onOpenReview,
  onOpenView,
  onTasksChanged,
}: {
  shipments: Shipment[];
  tasks: ApiTask[];
  reviewItems: ApiReviewItem[];
  orders: ApiOrder[];
  apiOnline: boolean;
  onOpenShipment: (pageId: string) => void;
  onOpenReview: (reviewItemId: string) => void;
  onOpenView: (view: BoardViewId) => void;
  onTasksChanged: () => Promise<unknown> | void;
}) {
  const index = useMemo(
    () => calendarIndexFor({ shipments, tasks, reviewItems, orders }),
    [shipments, tasks, reviewItems, orders],
  );
  const [prefs, setPrefs] = useState(loadPrefs);
  // v2.25.0 从全局搜索点进来的那一天
  const [presetDay] = useState(takeCalendarDay);
  const [month, setMonth] = useState(() => (presetDay || index.today).slice(0, 7));
  const [selected, setSelected] = useState(presetDay || index.today);
  const [showPast, setShowPast] = useState(false);

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  const kinds = useMemo(() => new Set(prefs.kinds), [prefs.kinds]);
  const isWeek = prefs.mode === "week";
  const week = weekStart(selected);
  const counts = useMemo(() => (isWeek ? weekCounts(index, week) : monthCounts(index, month)), [index, month, isWeek, week]);
  const total = CAL_KINDS.reduce((n, k) => n + (kinds.has(k.kind) ? counts[k.kind] : 0), 0);

  function toggleKind(kind: CalKind) {
    setPrefs((p) => {
      const has = p.kinds.includes(kind);
      const next = has ? p.kinds.filter((k) => k !== kind) : [...p.kinds, kind];
      return { ...p, kinds: next.length ? next : p.kinds };
    });
  }

  /** 周视图：选中的日子决定是哪一周；月份跟着走，切回月视图还在这一周所在的月 */
  function selectDay(day: string) {
    setSelected(day);
    setMonth(day.slice(0, 7));
  }

  function goMonth(next: string) {
    setMonth(next);
    setSelected(next === index.today.slice(0, 7) ? index.today : `${next}-01`);
  }

  return (
    <section className="section cal-page" aria-labelledby="cal-heading">
      <h2 id="cal-heading" className="visually-hidden">
        日历
      </h2>

      <div className="cal-controls" aria-label="日历视图与筛选">
        <div className="cal-nav">
          {isWeek ? (
            <div className="cal-month-switch">
              <button type="button" aria-label="上一周" onClick={() => selectDay(shiftDay(selected, -7))}>
                ‹
              </button>
              <span className="tabular-nums">{weekLabel(week, index.today)}</span>
              <button type="button" aria-label="下一周" onClick={() => selectDay(shiftDay(selected, 7))}>
                ›
              </button>
            </div>
          ) : (
            <div className="cal-month-switch">
              <button type="button" aria-label="上个月" onClick={() => goMonth(shiftMonth(month, -1))}>
                ‹
              </button>
              <span className="tabular-nums">
                {month.slice(0, 4)} 年 {Number(month.slice(5, 7))} 月
              </span>
              <button type="button" aria-label="下个月" onClick={() => goMonth(shiftMonth(month, 1))}>
                ›
              </button>
            </div>
          )}
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => (isWeek ? selectDay(index.today) : goMonth(index.today.slice(0, 7)))}
          >
            今天
          </button>
        </div>

        <div className="cal-tabs" role="tablist" aria-label="日历视图切换">
          {MODES.map(({ mode: m, label }) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={prefs.mode === m}
              onClick={() => setPrefs((p) => ({ ...p, mode: m }))}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="cal-kinds" aria-label="事项类型筛选">
          {CAL_KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="cal-kind"
              data-kind={k.kind}
              aria-pressed={kinds.has(k.kind)}
              onClick={() => toggleKind(k.kind)}
            >
              <span className="cal-dot" aria-hidden="true" />
              {k.label}
              <span className="tabular-nums">{counts[k.kind]}</span>
            </button>
          ))}
          <GoogleCalendarSync apiOnline={apiOnline} />
        </div>
      </div>

      <p className="cal-stats tabular-nums">
        {isWeek ? "本周" : "本月"}共 {total} 项 · 需跟进 {kinds.has("follow") ? counts.follow : 0} · 待办 {kinds.has("task") ? counts.task : 0} ·
        预计到达 / 物流 {kinds.has("eta") ? counts.eta : 0}
        {apiOnline ? "" : " · 服务端离线，只显示已加载的数据"}
      </p>

      {prefs.mode === "month" ? (
        <div className="cal-month">
          <MonthGrid
            month={month}
            today={index.today}
            selected={selected}
            onSelect={setSelected}
            items={(day) => itemsOn(index, day, kinds)}
          />
          <DayPanel
            key={selected}
            day={selected}
            today={index.today}
            items={itemsOn(index, selected, kinds)}
            apiOnline={apiOnline}
            onOpen={(item) => openItem(item)}
            onTasksChanged={onTasksChanged}
          />
        </div>
      ) : isWeek ? (
        <div className="cal-weekview">
          <WeekGrid
            start={week}
            today={index.today}
            selected={selected}
            onSelect={selectDay}
            items={(day) => itemsOn(index, day, kinds)}
            onOpen={(item) => openItem(item)}
          />
          <DayPanel
            key={selected}
            day={selected}
            today={index.today}
            items={itemsOn(index, selected, kinds)}
            apiOnline={apiOnline}
            onOpen={(item) => openItem(item)}
            onTasksChanged={onTasksChanged}
          />
        </div>
      ) : (
        <ListView
          month={month}
          days={daysInMonthWithItems(index, month)}
          today={index.today}
          showPast={showPast}
          onTogglePast={() => setShowPast((v) => !v)}
          items={(day) => itemsOn(index, day, kinds)}
          onOpen={(item) => openItem(item)}
        />
      )}
    </section>
  );

  function openItem(item: CalItem) {
    if (item.kind === "task") onOpenView("tasks");
    else if (item.kind === "review" && item.reviewId) onOpenReview(item.reviewId);
    else if (item.kind === "fee") onOpenView("bill");
    else if (item.pageId) onOpenShipment(item.pageId);
  }
}

function actionLabel(item: CalItem): string {
  switch (item.kind) {
    case "task":
      return "打开待办";
    case "review":
      return "去核实";
    case "fee":
      return "在账单中查看";
    default:
      return "打开运单详情";
  }
}

function MonthGrid({
  month,
  today,
  selected,
  onSelect,
  items,
}: {
  month: string;
  today: string;
  selected: string;
  onSelect: (day: string) => void;
  items: (day: string) => CalItem[];
}) {
  const weeks = useMemo(() => monthGrid(month), [month]);
  return (
    <div className="cal-grid" role="grid" aria-label={`${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月日历`}>
      <div className="cal-weekdays" role="row">
        {["一", "二", "三", "四", "五", "六", "日"].map((w) => (
          <div key={w} role="columnheader">
            {w}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div className="cal-week" role="row" key={week[0]!.day}>
          {week.map((c) => {
            const list = items(c.day);
            return (
              <div
                key={c.day}
                role="gridcell"
                tabIndex={0}
                className="cal-cell"
                data-out={c.inMonth ? undefined : "1"}
                data-weekend={c.weekend ? "1" : undefined}
                data-today={c.day === today ? "1" : undefined}
                aria-selected={c.day === selected}
                aria-label={`${c.day}，${list.length} 项`}
                onClick={() => onSelect(c.day)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(c.day);
                  }
                }}
              >
                <span className="cal-date tabular-nums">
                  {c.inMonth ? c.date : `${Number(c.day.slice(5, 7))}/${c.date}`}
                  {c.day === today ? <span className="cal-today-tag">今天</span> : null}
                </span>
                {list.slice(0, CELL_MAX).map((i) => (
                  <span key={i.key} className="cal-chip" title={i.cell} data-kind={i.kind} data-forecast={i.forecast ? "1" : undefined}>
                    <span aria-hidden="true">{KIND_ICON[i.kind]}</span>
                    <b className="cal-chip-text">{i.cell}</b>
                  </span>
                ))}
                {list.length > CELL_MAX ? <span className="cal-more">还有 {list.length - CELL_MAX} 项</span> : null}
                {list.length ? <span className="cal-count tabular-nums">{list.length} 项</span> : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** 周视图（v2.61.0）：周一到周日 7 列，每天先列 WEEK_CELL_MAX 条（带时间），点日期或「还有 N 项」看当天全部。 */
function WeekGrid({
  start,
  today,
  selected,
  onSelect,
  items,
  onOpen,
}: {
  start: string;
  today: string;
  selected: string;
  onSelect: (day: string) => void;
  items: (day: string) => CalItem[];
  onOpen: (item: CalItem) => void;
}) {
  const days = useMemo(() => weekDays(start), [start]);
  return (
    <div className="cal-wgrid" role="grid" aria-label={`${start} 起的一周`}>
      <div className="cal-wrow" role="row">
        {days.map((c, i) => {
          const list = items(c.day);
          const head = dayHeading(c.day);
          return (
            <div
              key={c.day}
              role="gridcell"
              className="cal-wcol"
              data-weekend={c.weekend ? "1" : undefined}
              data-today={c.day === today ? "1" : undefined}
              aria-selected={c.day === selected}
            >
              <button
                type="button"
                className="cal-whead"
                aria-label={`${head}，${list.length} 项`}
                aria-pressed={c.day === selected}
                onClick={() => onSelect(c.day)}
              >
                <span className="cal-wday">周{"一二三四五六日"[i]}</span>
                <span className="cal-wdate tabular-nums">
                  {c.date === 1 || i === 0 ? `${Number(c.day.slice(5, 7))}/${c.date}` : c.date}
                </span>
                {c.day === today ? <span className="cal-today-tag">今天</span> : null}
                <span className="cal-wcount tabular-nums">{list.length ? `${list.length} 项` : ""}</span>
              </button>
              <ul className="cal-witems">
                {list.slice(0, WEEK_CELL_MAX).map((it) => (
                  <li key={it.key}>
                    <button
                      type="button"
                      className="cal-wchip"
                      data-kind={it.kind}
                      data-forecast={it.forecast ? "1" : undefined}
                      title={`${it.title}${it.refNo ? ` · ${it.refNo}` : ""} · ${actionLabel(it)}`}
                      onClick={() => onOpen(it)}
                    >
                      <span className="cal-wchip-time tabular-nums">
                        <span aria-hidden="true">{KIND_ICON[it.kind]}</span> {it.time}
                      </span>
                      {/* 待办用完整标题（两行截断），其他类型的短文字带单号尾号 */}
                      <span className="cal-wchip-text">{it.kind === "task" ? it.title : it.cell}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {list.length > WEEK_CELL_MAX ? (
                <button type="button" className="cal-more cal-wmore" onClick={() => onSelect(c.day)}>
                  还有 {list.length - WEEK_CELL_MAX} 项 ›
                </button>
              ) : list.length ? null : (
                <span className="cal-wempty">—</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DayPanel({
  day,
  today,
  items,
  apiOnline,
  onOpen,
  onTasksChanged,
}: {
  day: string;
  today: string;
  items: CalItem[];
  apiOnline: boolean;
  onOpen: (item: CalItem) => void;
  onTasksChanged: () => Promise<unknown> | void;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<Partial<Record<CalKind, boolean>>>({});
  // 待办关联的文档（v2.8.0）：一次取回全部（数量不多），按待办分。
  const idsKey = items
    .map((i) => i.taskId)
    .filter(Boolean)
    .join(",");
  const [links, setLinks] = useState<TaskLink[]>([]);
  const [linkTick, setLinkTick] = useState(0);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  useEffect(() => {
    if (!apiOnline || !idsKey) return;
    let live = true;
    void fetchAllTaskLinks().then((l) => {
      if (live) setLinks(l);
    });
    return () => {
      live = false;
    };
  }, [apiOnline, idsKey, linkTick]);
  useEffect(() => {
    if (!apiOnline || !idsKey) return;
    void fetchGoogleStatus()
      .then((g) => setGoogle(g))
      .catch(() => undefined);
  }, [apiOnline, idsKey]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t || saving) return;
    setSaving(true);
    setMsg("");
    const res = await createTask({ title: t, dueAt: `${day}T09:00:00+08:00` }).catch((err: Error) => ({ ok: false, message: err.message }));
    setSaving(false);
    if (!res.ok) {
      setMsg(res.message || "新建失败");
      return;
    }
    setTitle("");
    setAdding(false);
    await onTasksChanged();
  }

  const groups = CAL_KINDS.map((k) => ({ ...k, list: items.filter((i) => i.kind === k.kind) })).filter((g) => g.list.length);
  const head = dayHeading(day);

  return (
    <aside className="cal-panel" aria-label="选中日期详情">
      <header className="cal-panel-head">
        <div>
          <h3>
            {head.replace(/ 周.$/, "")}
            {day === today ? " · 今天" : ""}
          </h3>
          <span>
            {head.slice(-2)} · 共 {items.length} 项
          </span>
        </div>
        {apiOnline ? (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setAdding((v) => !v)}>
            ＋ 新建待办
          </button>
        ) : null}
      </header>
      {msg ? <p className="form-msg form-msg-error" role="alert">{msg}</p> : null}
      {adding ? (
        <form className="cal-add" onSubmit={(e) => void submit(e)}>
          <input
            autoFocus
            value={title}
            placeholder="待办内容（截止这天 09:00）"
            onChange={(e) => setTitle(e.target.value)}
            aria-label="待办内容"
          />
          <button type="submit" className="btn-primary btn-sm" disabled={saving || !title.trim()}>
            {saving ? "添加中…" : "添加"}
          </button>
        </form>
      ) : null}
      {groups.length ? (
        groups.map((g) => {
          const shown = open[g.kind] ? g.list : g.list.slice(0, PANEL_GROUP_MAX);
          return (
            <section key={g.kind} className="cal-panel-group" data-kind={g.kind}>
              <h4>
                {g.label}（{g.list.length}）
              </h4>
              <ul>
                {shown.map((i) => (
                  <li key={i.key}>
                    <button type="button" className="cal-panel-item" onClick={() => onOpen(i)}>
                      <span className="cal-panel-title">{i.title}</span>
                      <small>
                        <span className="cal-tag" data-kind={i.kind} data-forecast={i.forecast ? "1" : undefined}>
                          {i.tag}
                        </span>
                        {i.refNo ? <span className="mono-track">{i.refNo}</span> : null}
                        <span className="tabular-nums">{i.time}</span>
                        <span className="cal-panel-go">{actionLabel(i)} ›</span>
                      </small>
                    </button>
                    {i.taskId && apiOnline ? (
                      <TaskLinks
                        taskId={i.taskId}
                        links={links.filter((l) => l.taskId === i.taskId)}
                        google={google}
                        onChanged={() => setLinkTick((n) => n + 1)}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              {g.list.length > shown.length ? (
                <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen((o) => ({ ...o, [g.kind]: true }))}>
                  还有 {g.list.length - shown.length} 项 · 全部显示
                </button>
              ) : null}
            </section>
          );
        })
      ) : (
        <p className="field-hint">这天没有事项。</p>
      )}
    </aside>
  );
}

function ListView({
  month,
  days,
  today,
  showPast,
  onTogglePast,
  items,
  onOpen,
}: {
  month: string;
  days: string[];
  today: string;
  showPast: boolean;
  onTogglePast: () => void;
  items: (day: string) => CalItem[];
  onOpen: (item: CalItem) => void;
}) {
  const [more, setMore] = useState<Record<string, number>>({});
  const groups = days.map((day) => ({ day, list: items(day) })).filter((g) => g.list.length);
  const fold = foldsPast(month, today);
  const shown = showPast || !fold ? groups : groups.filter((g) => g.day >= today);
  const pastCount = groups.reduce((n, g) => n + (g.day < today ? g.list.length : 0), 0);

  return (
    <div className="cal-list">
      {fold ? (
        <div className="cal-list-bar">
          <button type="button" className="btn-ghost btn-sm" aria-expanded={showPast} onClick={onTogglePast}>
            {showPast ? "隐藏已过去的事项" : `显示已过去的事项（${pastCount}）`}
          </button>
        </div>
      ) : null}
      {shown.length ? null : <p className="field-hint">{groups.length ? "今天起到月底没有事项。" : "这个月没有事项。"}</p>}
      {shown.map((g) => {
        const n = more[g.day] ?? LIST_DAY_FIRST;
        return (
          <section key={g.day} className="cal-day" data-today={g.day === today ? "1" : undefined}>
            <header>
              <h3 className="tabular-nums">
                {dayHeading(g.day)}
                {g.day === today ? " · 今天" : ""}
              </h3>
              <span className="tabular-nums">{g.list.length} 项</span>
            </header>
            <div className="table-wrap">
              <table className="cal-table">
                <thead>
                  <tr>
                    <th>类型</th>
                    <th>事项</th>
                    <th>关联运单</th>
                    <th>时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {g.list.slice(0, n).map((i) => (
                    <tr key={i.key} data-kind={i.kind}>
                      <td>
                        <span className="cal-tag" data-kind={i.kind} data-forecast={i.forecast ? "1" : undefined}>
                          {i.tag}
                        </span>
                      </td>
                      <td>{i.title}</td>
                      <td>
                        {i.refName || i.refNo ? (
                          <span className="cal-ref">
                            {i.refName ? <span>{i.refName}</span> : null}
                            {i.refNo ? (
                              <>
                                <span className="mono-track">{i.refNo}</span>
                                <CopyButton text={i.refNo} />
                              </>
                            ) : null}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="tabular-nums">{i.time}</td>
                      <td>
                        <button type="button" className="fx-bill-link" onClick={() => onOpen(i)}>
                          {actionLabel(i)}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {g.list.length > n ? (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => setMore((m) => ({ ...m, [g.day]: n + 200 }))}
              >
                还有 {g.list.length - n} 项 · 再显示 {Math.min(200, g.list.length - n)} 项
              </button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
