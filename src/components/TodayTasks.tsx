import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { SourceOriginalPanel } from "./SourceOriginalPanel.tsx";
import type { BoardViewId } from "../lib/boardNav.ts";
import type { ApiReviewItem } from "../lib/reviewApi.ts";
import { buildTaskCard, filterTaskCards, pinFirst, type TaskCardView } from "../lib/taskCard.ts";
import {
  TASK_VIEWS,
  dueFromDate,
  formatTaskDay,
  rowsForView,
  taskBadge,
  viewCounts,
  type TaskView,
} from "../lib/taskList.ts";
import {
  completeTask,
  createTask,
  fetchTasks,
  formatCompletedClock,
  ignoreTask,
  reopenTask,
  setTaskDue,
  setTaskKind,
  shanghaiDateKey,
  type ApiTask,
} from "../lib/tasksApi.ts";
import { TASK_PROVIDER_LABEL, isTaskProvider } from "../../shared/contracts/taskSync.ts";
import { fetchAllTaskLinks } from "../lib/taskLinksApi.ts";
import { safeExternalUrl } from "../lib/safeUrl.ts";
import type { Shipment } from "../types.ts";
import { TASK_KIND_LABEL, taskKind, type TaskKind } from "../../shared/domain/taskKind.ts";
import { useNow } from "../lib/useNow.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import { StatusLight } from "./StatusLight.tsx";
import { taskMailId, type MailTarget } from "../lib/mailNav.ts";
import { useMailRefs } from "../lib/mailRefs.ts";
import { MailLinks } from "./MailLinks.tsx";

const PAGE_SIZE = 30;

/** Row fade after 完成 / 忽略 (matches .nt-row[data-leaving] in CSS). */
const LEAVE_MS = 320;

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

function withId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  next.add(id);
  return next;
}

function withoutId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
}

function isCompletedToday(task: ApiTask, todayKey: string): boolean {
  if (task.status !== "done" || !task.completedAt) return false;
  const ms = Date.parse(task.completedAt);
  if (!Number.isFinite(ms)) return false;
  return shanghaiDateKey(ms) === todayKey;
}

type TaskCta = { label: string; run: () => void };

/**
 * 待办事情清单（v2.10.0，Stitch「待办事情清单」，Notion 风格）：
 * 视图标签（全部 / 今天 / 待完成 / 已完成）+「待完成」「已完成」两组。勾选完成，
 * 已完成的取消勾选恢复；每行有日期、关联包裹（小图 + 单号 + 商品）、说明和入口。
 */
const RowFailed = ({ text }: { text: string }) => (
  <p className="form-msg form-msg-error" role="alert">
    {text}
  </p>
);

export function TodayTasks({
  tasks,
  reviewItems = [],
  shipments = [],
  apiOnline,
  onChanged,
  onOpenReview,
  onOpenView,
  onOpenShipment,
  onOpenMail,
}: {
  tasks: ApiTask[];
  /** Open review items used to resolve 核实：missing_keys titles. */
  reviewItems?: ApiReviewItem[];
  shipments?: Shipment[];
  apiOnline: boolean;
  onChanged: () => void | Promise<void>;
  onOpenReview?: (reviewItemId: string) => void;
  onOpenView?: (view: BoardViewId) => void;
  onOpenShipment?: (pageId: string) => void;
  /** 在信上标「要处理」来的：打开「收到的邮件」里那一封 */
  onOpenMail?: (target: MailTarget) => void;
}) {
  const [view, setView] = useState<TaskView>("all");
  const [query, setQuery] = useState("");
  /** v3.1 工作 / 货物分开看（R3.5） */
  const [kind, setKind] = useState<TaskKind | "all">("all");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [doneOpen, setDoneOpen] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [tracking, setTracking] = useState("");
  const [createErr, setCreateErr] = useState("");
  const [saving, setSaving] = useState(false);
  // Per-row state, so acting on one row never re-enables another.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  // 完成 / 忽略 are optimistic: the row ticks and animates out at once
  // (leaving), then is hidden (gone) without waiting for the server or the
  // list refetch. A failed request brings it back with an error.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  /** 哪一条没改成、为什么：写在那一条里面。清单有几十条时，写在页尾看不到 */
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  /** Task just made with 「新建事项」: pinned to the top and highlighted so it is visible at once. */
  const [justCreated, setJustCreated] = useState<string | null>(null);
  const [originalReview, setOriginalReview] = useState<Partial<ApiReviewItem> | null>(null);
  const [doneToday, setDoneToday] = useState<ApiTask[]>([]);
  const [sessionDone, setSessionDone] = useState<ApiTask[]>([]);
  const [reopened, setReopened] = useState<ReadonlySet<string>>(() => new Set());
  const nowMs = useNow();

  // ⋯ menus are <details>: close them on an outside click or Esc, like a popover.
  useEffect(() => {
    function closeMenus(except?: EventTarget | null) {
      for (const el of document.querySelectorAll<HTMLDetailsElement>("details.nt-menu[open]")) {
        if (except instanceof Node && el.contains(except)) continue;
        el.open = false;
      }
    }
    const onDown = (e: PointerEvent) => closeMenus(e.target);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const reviewById = useMemo(() => {
    const map = new Map<string, ApiReviewItem>();
    for (const item of reviewItems) map.set(item.id, item);
    return map;
  }, [reviewItems]);

  const shipmentByTracking = useMemo(() => {
    const map = new Map<string, Shipment>();
    for (const s of shipments) {
      const no = (s.trackingNo || "").trim();
      if (no) map.set(no, s);
    }
    return map;
  }, [shipments]);

  const shipmentByPackage = useMemo(() => {
    const map = new Map<string, Shipment>();
    for (const s of shipments) if (s.serverPackageId) map.set(s.serverPackageId, s);
    return map;
  }, [shipments]);

  useEffect(() => {
    if (!apiOnline) return;
    let cancelled = false;
    const todayKey = shanghaiDateKey(Date.now());
    fetchTasks({ status: "done" })
      .then((rows) => {
        if (!cancelled) setDoneToday(rows.filter((t) => isCompletedToday(t, todayKey)));
      })
      .catch(() => {
        if (!cancelled) setDoneToday([]);
      });
    return () => {
      cancelled = true;
    };
  }, [apiOnline, tasks]);

  const liveTasks = useMemo(
    () => tasks.filter((t) => t.status === "open" && !gone.has(t.id) && (kind === "all" || taskKind(t) === kind)),
    [tasks, gone, kind],
  );

  const completed = useMemo(() => {
    const map = new Map<string, ApiTask>();
    for (const t of doneToday) map.set(t.id, t);
    for (const t of sessionDone) map.set(t.id, t);
    return [...map.values()]
      .filter((t) => !reopened.has(t.id) && (kind === "all" || taskKind(t) === kind) && !liveTasks.some((o) => o.id === t.id))
      .sort((a, b) => (Date.parse(b.completedAt || "") || 0) - (Date.parse(a.completedAt || "") || 0));
  }, [doneToday, sessionDone, reopened, liveTasks, kind]);

  // 从飞书、Notion、Google Tasks 拉来的：⋯ 里可以打开原文
  const [originals, setOriginals] = useState<ReadonlyMap<string, string>>(() => new Map());
  const pulledIds = useMemo(() => tasks.filter((t) => isTaskProvider(t.source)).map((t) => t.id).join(), [tasks]);
  useEffect(() => {
    if (!pulledIds) return;
    let cancelled = false;
    const pulled = new Set(pulledIds.split(","));
    fetchAllTaskLinks()
      .then((links) => {
        // 同步时先放原文链接，手动加的在后面：每条取第一个
        const map = new Map<string, string>();
        for (const l of links) {
          const url = pulled.has(l.taskId) && !map.has(l.taskId) ? safeExternalUrl(l.url) : null;
          if (url) map.set(l.taskId, url);
        }
        if (!cancelled) setOriginals(map);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pulledIds]);

  const counts = useMemo(() => viewCounts(liveTasks, completed, nowMs), [liveTasks, completed, nowMs]);

  const groups = useMemo(() => {
    const byView = rowsForView(view, liveTasks, completed, nowMs);
    let open = filterTaskCards(byView.open, { reviewById, type: "all", facet: "all", query });
    if (justCreated) open = pinFirst(open, justCreated);
    const q = query.trim().toLowerCase();
    const done = byView.done
      .map((task) => ({ task, card: buildTaskCard(task, { reviewById }) }))
      .filter(({ card }) => !q || card.searchText.includes(q));
    return { open, done };
  }, [view, liveTasks, completed, nowMs, reviewById, query, justCreated]);

  const shown = groups.open.slice(0, visible);
  /** 这条待办说的是哪封信 */
  const mailIdOf = (task: ApiTask) => taskMailId(task) ?? task.sourceRecordId ?? (task.review ?? reviewById.get(task.objectId ?? ""))?.sourceRecordId;
  const { mails } = useMailRefs({ mails: shown.map((x) => mailIdOf(x.task)) }, apiOnline);

  function linkedShipment(task: ApiTask, card: TaskCardView): Shipment | undefined {
    if (task.objectType === "package" && task.objectId) return shipmentByPackage.get(task.objectId);
    return card.trackingNo ? shipmentByTracking.get(card.trackingNo) : undefined;
  }

  function resolveCta(task: ApiTask, card: TaskCardView, ship: Shipment | undefined): TaskCta | null {
    const mailId = taskMailId(task);
    if (mailId && onOpenMail) return { label: "看这封信", run: () => onOpenMail({ id: mailId }) };
    if (card.reviewId && onOpenReview) {
      return { label: "前往核实", run: () => onOpenReview(card.reviewId!) };
    }
    if (ship && onOpenShipment) {
      return { label: "打开运单", run: () => onOpenShipment(ship.pageId || ship.id) };
    }
    if ((task.type === "customs" || task.type === "pickup") && onOpenView) {
      return { label: "查看检测", run: () => onOpenView("trackWatch") };
    }
    if (onOpenView && task.type !== "manual") {
      return { label: "查看清单", run: () => onOpenView("ledger") };
    }
    return null;
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    setFailed(null);
    setCreateErr("");
    try {
      const result = await createTask({
        title: title.trim(),
        type: "manual",
        dueAt: dueFromDate(date),
        trackingNo: tracking.trim() || undefined,
        // 挂了单号的是货物的事，否则跟着当前看的那一类
        kind: tracking.trim() ? "goods" : kind === "goods" ? "goods" : "work",
      });
      if (!result.ok) {
        setCreateErr(result.message || "添加失败");
        return;
      }
      setTitle("");
      setDate("");
      setTracking("");
      setShowCreate(false);
      // Clear filters so the new task is not hidden, and show it first.
      setView("all");
      setQuery("");
      setVisible(PAGE_SIZE);
      setJustCreated(result.task?.id ?? null);
      await onChanged();
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  /** 改一条、它还留在原处的（截止时间、工作 / 货物、恢复）：做完之前这一条点不了第二次 */
  async function change(id: string, job: () => Promise<{ ok: boolean; message?: string }>, done?: () => void) {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setBusyIds((prev) => withId(prev, id));
    setFailed(null);
    try {
      const r = await job();
      if (!r.ok) {
        setFailed({ id, text: r.message || "没改成" });
        return;
      }
      done?.();
      await onChanged();
    } catch (err) {
      setFailed({ id, text: err instanceof Error ? err.message : String(err) });
    } finally {
      inFlight.current.delete(id);
      setBusyIds((prev) => withoutId(prev, id));
    }
  }

  async function runAction(id: string, action: "complete" | "ignore" | "due", dueAt?: string | null) {
    if (action === "due") return change(id, () => setTaskDue(id, dueAt ?? null));
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setFailed(null);

    const snapshot = liveTasks.find((t) => t.id === id);
    setLeaving((prev) => withId(prev, id));
    const animation = sleep(LEAVE_MS).then(() => setGone((prev) => withId(prev, id)));
    let ok = false;
    try {
      const result = action === "complete" ? await completeTask(id) : await ignoreTask(id);
      ok = result.ok;
      if (!ok) setFailed({ id, text: result.message || "没改成" });
    } catch (err) {
      setFailed({ id, text: err instanceof Error ? err.message : String(err) });
    }
    await animation;
    if (!ok) {
      setGone((prev) => withoutId(prev, id));
      setLeaving((prev) => withoutId(prev, id));
      inFlight.current.delete(id);
      return;
    }
    if (action === "complete" && snapshot) {
      setReopened((prev) => withoutId(prev, id));
      setSessionDone((prev) => [
        { ...snapshot, status: "done", completedAt: new Date().toISOString() },
        ...prev.filter((t) => t.id !== id),
      ]);
    }
    try {
      // Refresh counts / list after the row is already gone; once the parent
      // list no longer has the task, the optimistic markers can be dropped.
      await onChanged();
      setGone((prev) => withoutId(prev, id));
      setLeaving((prev) => withoutId(prev, id));
    } catch {
      // keep it hidden: the server already completed it
    } finally {
      inFlight.current.delete(id);
    }
  }

  const reopen = (id: string) =>
    change(id, () => reopenTask(id), () => {
      setReopened((prev) => withId(prev, id));
      setSessionDone((prev) => prev.filter((t) => t.id !== id));
    });

  function cancelCreate() {
    setShowCreate(false);
    setTitle("");
    setDate("");
    setTracking("");
    setCreateErr("");
  }

  const showOpen = view !== "completed";
  const showDone = view !== "pending";
  const nothing = (!showOpen || !groups.open.length) && (!showDone || !groups.done.length);

  return (
    <section className="section tasks-section nt-tasks" aria-labelledby="tasks-heading">
      <header className="nt-page-head">
        <h2 id="tasks-heading" className="nt-page-title">
          待办事情清单
        </h2>
        <p className="nt-page-desc">汇总需要跟进的物流异常、账单核对与个人自由待办事项；勾选即完成，取消勾选可恢复。</p>
      </header>

      {!apiOnline ? (
        <p className="empty">启动 API（npm run server）后可管理待办。</p>
      ) : (
        <>
          <div className="nt-viewbar">
            <div className="nt-tabs" role="tablist" aria-label="待办视图筛选">
              {TASK_VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  className="nt-tab"
                  title={v.hint}
                  aria-selected={view === v.id}
                  onClick={() => {
                    setView(v.id);
                    setVisible(PAGE_SIZE);
                  }}
                >
                  {v.label} <span className="nt-tab-count tabular-nums">{counts[v.id]}</span>
                </button>
              ))}
            </div>
            <div className="wh-seg" role="group" aria-label="工作还是货物">
              {(["all", "work", "goods"] as const).map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setVisible(PAGE_SIZE); }}>
                  {k === "all" ? "全部" : TASK_KIND_LABEL[k]}
                </button>
              ))}
            </div>
            <div className="nt-viewbar-tools">
              <label className="nt-search">
                <SymbolIcon name="search" />
                <span className="visually-hidden">搜索待办</span>
                <input
                  value={query}
                  placeholder="搜索"
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setVisible(PAGE_SIZE);
                  }}
                />
              </label>
              {onOpenView ? (
                <button type="button" className="nt-tool" onClick={() => onOpenView("calendar")}>
                  <SymbolIcon name="calendar" /> 在日历中查看
                </button>
              ) : null}
              <button
                type="button"
                className="nt-new-btn"
                aria-expanded={showCreate}
                onClick={() => {
                  setShowCreate(true);
                  setFailed(null);
                }}
              >
                <SymbolIcon name="add" /> 新建事项
              </button>
            </div>
          </div>

          {showCreate ? (
            <form
              className="nt-create"
              onSubmit={(e) => void handleCreate(e)}
              onKeyDown={(e) => {
                if (e.key === "Escape") cancelCreate();
              }}
            >
              <div className="nt-create-fields">
                <input
                  className="nt-create-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="输入事项名称（必填，如：联系快递核对派送时间）"
                  aria-label="事项名称"
                  required
                  autoFocus
                  maxLength={300}
                />
                <input
                  type="date"
                  className="nt-create-date tabular-nums"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  aria-label="日期（选填）"
                />
                <input
                  className="nt-create-tracking"
                  value={tracking}
                  onChange={(e) => setTracking(e.target.value)}
                  placeholder="关联单号（选填）"
                  aria-label="关联单号（选填）"
                  maxLength={80}
                />
              </div>
              <div className="nt-create-foot">
                <span className={createErr ? "nt-create-hint nt-create-err" : "nt-create-hint"} role={createErr ? "alert" : undefined}>
                  {createErr || "日期与关联包裹均选填，支持个人自由待办；日期留空将显示「未设置」。"}
                </span>
                <span className="nt-create-btns">
                  <button type="button" className="nt-btn" onClick={cancelCreate}>
                    取消
                  </button>
                  <button type="submit" className="nt-btn nt-btn-dark" disabled={saving}>
                    {saving ? "添加中…" : "添加"}
                  </button>
                </span>
              </div>
            </form>
          ) : null}

          {showOpen ? (
            <section className="nt-group" aria-label="待完成事项">
              <div className="nt-group-head">
                <h3>待完成</h3>
                <span className="tabular-nums">{groups.open.length}</span>
              </div>
              {groups.open.length ? (
                <ul className="nt-list" aria-label="待完成事项">
                  {shown.map(({ task, card }) => {
                    const ship = linkedShipment(task, card);
                    const isLeaving = leaving.has(task.id);
                    const busy = busyIds.has(task.id) || isLeaving;
                    const badge = taskBadge(task, card.typeLabel, ship, nowMs);
                    const cta = resolveCta(task, card, ship);
                    const from = isTaskProvider(task.source) ? TASK_PROVIDER_LABEL[task.source] : null;
                    const original = originals.get(task.id);
                    const mail = mails[mailIdOf(task) ?? ""];
                    const note = card.snippet || ship?.latest || "";
                    return (
                      <li
                        key={task.id}
                        className="nt-row"
                        data-leaving={isLeaving ? "true" : undefined}
                        data-new={task.id === justCreated ? "true" : undefined}
                        aria-busy={isLeaving || undefined}
                      >
                        <label className="nt-check">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={isLeaving}
                            aria-label={`标记完成：${card.title}`}
                            onChange={() => void runAction(task.id, "complete")}
                          />
                          <span className="nt-check-box" aria-hidden="true">
                            <TickIcon />
                          </span>
                        </label>
                        <div className="nt-main">
                          <div className="nt-title-line">
                            <span className="nt-title">{card.title}</span>
                            {from ? <span className="nt-badge" data-tone="neutral">{from}</span> : null}
                            {badge ? (
                              <span className="nt-badge" data-tone={badge.tone}>
                                {badge.icon === "clock" ? <SymbolIcon name="clock" /> : null}
                                {badge.text}
                              </span>
                            ) : null}
                          </div>
                          <div className="nt-meta">
                            <span className="nt-day tabular-nums" data-unset={task.dueAt ? undefined : "true"}>
                              <SymbolIcon name="day" />
                              {formatTaskDay(task.dueAt, nowMs)}
                            </span>
                            <PackageChip ship={ship} trackingNo={ship?.trackingNo || card.trackingNo} nowMs={nowMs} />
                            {note ? (
                              <span className="nt-note" title={note}>
                                · {note}
                              </span>
                            ) : null}
                            {/* 信上来的待办，原信在「看这封信」里看 */}
                            <MailLinks mail={mail} read={!taskMailId(task)} />
                          </div>
                          {failed?.id === task.id ? <RowFailed text={failed.text} /> : null}
                        </div>
                        <div className="nt-actions">
                          {cta ? (
                            <button type="button" className="nt-open" disabled={busy} onClick={cta.run}>
                              {cta.label}
                              <SymbolIcon name="chevron" />
                            </button>
                          ) : null}
                          <details className="nt-menu">
                            <summary aria-label={`更多操作：${card.title}`}>
                              <span aria-hidden="true">⋯</span>
                            </summary>
                            <div className="nt-menu-pop">
                              {from && original ? (
                                <a className="nt-menu-item" href={original} target="_blank" rel="noreferrer">
                                  在{from}里打开
                                </a>
                              ) : null}
                              <button
                                type="button"
                                className="nt-menu-item"
                                disabled={busy}
                                onClick={(e) => {
                                  e.currentTarget.closest("details")?.removeAttribute("open");
                                  void change(task.id, () => setTaskKind(task.id, taskKind(task) === "work" ? "goods" : "work"));
                                }}
                              >
                                算作{TASK_KIND_LABEL[taskKind(task) === "work" ? "goods" : "work"]}待办
                              </button>
                              {card.reviewId && !mail ? (
                                <button
                                  type="button"
                                  className="nt-menu-item"
                                  disabled={busy}
                                  onClick={(e) => {
                                    e.currentTarget.closest("details")?.removeAttribute("open");
                                    const linked = task.review || reviewById.get(card.reviewId!) || null;
                                    setOriginalReview(
                                      linked
                                        ? { ...linked, id: linked.id || card.reviewId! }
                                        : { id: card.reviewId!, reason: task.type, proposed: {} },
                                    );
                                  }}
                                >
                                  查看原文件
                                </button>
                              ) : null}
                              <label className="nt-menu-field">
                                <span>截止</span>
                                <input
                                  type="datetime-local"
                                  disabled={busy}
                                  defaultValue={task.dueAt ? toDatetimeLocalValue(task.dueAt) : ""}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    void runAction(task.id, "due", v ? new Date(v).toISOString() : null);
                                  }}
                                />
                              </label>
                              <button
                                type="button"
                                className="nt-menu-item"
                                data-tone="danger"
                                disabled={busy}
                                onClick={() => void runAction(task.id, "ignore")}
                              >
                                忽略这条
                              </button>
                            </div>
                          </details>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="nt-empty">{view === "today" ? "今天没有到期的事项" : "当前筛选下暂无待完成事项"}</p>
              )}
              {visible < groups.open.length ? (
                <button type="button" className="nt-more" onClick={() => setVisible((n) => n + PAGE_SIZE)}>
                  再显示 {Math.min(PAGE_SIZE, groups.open.length - visible)} 条（共 {groups.open.length} 条）
                </button>
              ) : null}
            </section>
          ) : null}

          {showDone ? (
            <section className="nt-group nt-group-done" aria-label="已完成事项">
              <button
                type="button"
                className="nt-group-head nt-group-toggle"
                aria-expanded={doneOpen}
                onClick={() => setDoneOpen((v) => !v)}
              >
                <span className="nt-caret" aria-hidden="true">
                  <SymbolIcon name="expand" />
                </span>
                <h3>已完成</h3>
                <span className="tabular-nums">{groups.done.length}</span>
                <small>今天</small>
              </button>
              {doneOpen ? (
                groups.done.length ? (
                  <ul className="nt-list">
                    {groups.done.map(({ task, card }) => {
                      const ship = linkedShipment(task, card);
                      const busy = busyIds.has(task.id);
                      const clock = formatCompletedClock(task.completedAt);
                      return (
                        <li key={task.id} className="nt-row nt-row-done">
                          <label className="nt-check">
                            <input
                              type="checkbox"
                              checked
                              disabled={busy}
                              aria-label={`恢复待办：${card.title}`}
                              onChange={() => void reopen(task.id)}
                            />
                            <span className="nt-check-box" aria-hidden="true">
                              <TickIcon />
                            </span>
                          </label>
                          <div className="nt-main">
                            <div className="nt-title-line">
                              <span className="nt-title">{card.title}</span>
                            </div>
                            <div className="nt-meta">
                              <span className="nt-day tabular-nums">
                                <SymbolIcon name="day" />
                                {clock ? `${clock} 完成` : "已完成"}
                              </span>
                              <PackageChip ship={ship} trackingNo={ship?.trackingNo || card.trackingNo} nowMs={nowMs} />
                            </div>
                            {failed?.id === task.id ? <RowFailed text={failed.text} /> : null}
                          </div>
                          <div className="nt-actions">
                            {ship && onOpenShipment ? (
                              <button type="button" className="nt-open" onClick={() => onOpenShipment(ship.pageId || ship.id)}>
                                打开运单
                                <SymbolIcon name="chevron" />
                              </button>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="nt-empty">当前筛选下暂无已完成事项</p>
                )
              ) : null}
            </section>
          ) : null}

          {nothing && (query || view !== "all") ? (
            <div className="nt-global-empty">
              <SymbolIcon name="box" />
              <p>当前视图下没有符合条件的待办事项</p>
            </div>
          ) : null}
        </>
      )}

      {originalReview ? (
        <SourceOriginalPanel
          review={originalReview}
          onClose={() => setOriginalReview(null)}
          onOpenReview={
            onOpenReview
              ? (id) => {
                  setOriginalReview(null);
                  onOpenReview(id);
                }
              : undefined
          }
        />
      ) : null}
    </section>
  );
}

/** 关联包裹：状态灯 + 商品首字小图 + 单号 + 商品名。 */
function PackageChip({ ship, trackingNo, nowMs }: { ship: Shipment | undefined; trackingNo: string; nowMs: number }) {
  if (!trackingNo) return null;
  const product = (ship?.item || ship?.name || "").trim();
  return (
    <span className="nt-pkg">
      {ship ? <StatusLight light={shipmentLight(ship, nowMs)} speak /> : null}
      {product ? (
        <span className="nt-pkg-thumb" aria-hidden="true">
          {[...product][0]}
        </span>
      ) : null}
      <code className="nt-pkg-no">{trackingNo}</code>
      {product ? <span className="nt-pkg-name">{product}</span> : null}
    </span>
  );
}

function TickIcon() {
  return (
    <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
      <path d="M2.2 6.3l2.4 2.4 5-5.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 小图标（设计稿用 Material Symbols；这里用内联 SVG，不加载字体）。 */
function SymbolIcon({ name }: { name: "search" | "calendar" | "add" | "clock" | "day" | "chevron" | "expand" | "box" }) {
  const common = {
    viewBox: "0 0 16 16",
    width: 14,
    height: 14,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: `nt-ico nt-ico-${name}`,
  };
  switch (name) {
    case "search":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5l3 3" />
        </svg>
      );
    case "calendar":
    case "day":
      return (
        <svg {...common}>
          <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" />
          <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" />
        </svg>
      );
    case "add":
      return (
        <svg {...common}>
          <path d="M8 3v10M3 8h10" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M8 5v3.2l2 1.3" />
        </svg>
      );
    case "chevron":
      return (
        <svg {...common}>
          <path d="M6 4l4 4-4 4" />
        </svg>
      );
    case "expand":
      return (
        <svg {...common}>
          <path d="M4 6l4 4 4-4" />
        </svg>
      );
    case "box":
      return (
        <svg {...common} width={24} height={24}>
          <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
          <path d="M5.3 8.2l1.9 1.9 3.6-3.9" />
        </svg>
      );
  }
}

/** datetime-local expects local wall time without zone. */
function toDatetimeLocalValue(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
