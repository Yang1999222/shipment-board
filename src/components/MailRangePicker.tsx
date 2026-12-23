import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  MAIL_PRESETS,
  MAIL_PRESET_LABEL,
  MAIL_WINDOW_MAX_DAYS,
  addDays,
  checkWindow,
  lastDaysWindow,
  lastEndDay,
  monthGrid,
  presetWindow,
  shDay,
  shMs,
  shiftMonth,
  splitWindow,
  windowLabel,
  windowShort,
  type MailPreset,
  type MailWindow,
} from "../domain/mailWindow.ts";
import { countMailWindow, fetchMailDays, mailPullButtonLabel, mailShortTime, prefsWindow, type MailPullPrefs } from "../lib/mailApi.ts";

const WEEK = ["一", "二", "三", "四", "五", "六", "日"];

type Draft = { preset: MailPreset; from: string | null; to: string | null };

function draftOf(p: Pick<MailPullPrefs, "preset" | "window">, nowMs: number): Draft {
  const w = prefsWindow(p, nowMs);
  return { preset: p.preset, from: w?.from ?? null, to: w?.to ?? null };
}

function draftWindow(d: Draft): MailWindow | null {
  return d.from && d.to ? { from: d.from, to: d.to } : null;
}

/**
 * v2.34.0 邮件拉取范围 · 日历选择 (Stitch「录入与运维 · 邮件拉取范围」 and
 * 「超过 90 天」): quick ranges, a two-month calendar with dots on the days
 * that brought forwarder mail, minute fields, the 90-day limit with
 * 「改为最近 90 天」 or 「分两次拉取」, and 「预计拉取约 N 封」.
 */
export function MailRangePicker({
  prefs,
  disabled,
  lastPullAt,
  apiOnline,
  onApply,
  onSplitPull,
  direct = false,
  busy = false,
  onUnreadOnly,
  mailboxes = [],
  onMailbox,
}: {
  prefs: MailPullPrefs;
  disabled: boolean;
  lastPullAt: string | null;
  apiOnline: boolean;
  onApply: (next: Pick<MailPullPrefs, "preset" | "window">) => void;
  onSplitPull: (windows: MailWindow[]) => void;
  /** v3 主界面：按钮是「按日期拉邮件」，选好直接拉，不用先「应用」。 */
  direct?: boolean;
  busy?: boolean;
  /** 给了就在弹窗里显示「仅未读邮件」。 */
  onUnreadOnly?: (v: boolean) => void;
  /** v3.4.0 可以选的邮箱（两个起才显示选单）；空 = 全部 */
  mailboxes?: { id: string; label: string }[];
  onMailbox?: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState<Draft>(() => draftOf(prefs, now));
  const today = shDay(now);
  const [view, setView] = useState(() => ({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) }));
  const [estimate, setEstimate] = useState<{ key: string; count: number | null; missing: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);

  const sinceLast = lastPullAt ? mailShortTime(lastPullAt) : "";
  const applied = prefsWindow(prefs, now);
  const summary = applied ? windowLabel(applied, now) : sinceLast ? `自上次拉取以来 · ${sinceLast} 起` : "自上次拉取以来";

  function openPicker() {
    const t = Date.now();
    setNow(t);
    const d = draftOf(prefs, t);
    setDraft(d);
    const anchor = d.to ? d.to.slice(0, 10) : shDay(t);
    setView({ year: Number(anchor.slice(0, 4)), month: Number(anchor.slice(5, 7)) });
    setShift(0);
    setOpen(true);
  }

  // Close on Esc and on a click outside (as 取消).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  // Keep the popover inside the window.
  useLayoutEffect(() => {
    if (!open || !popRef.current) return;
    const r = popRef.current.getBoundingClientRect();
    // clientWidth 不含滚动条，不然右边会多出十几像素、冒出横向滚动条。
    const over = r.right - shift - (document.documentElement.clientWidth - 12);
    setShift(over > 0 ? -Math.min(over, r.left - shift - 12) : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const left = shiftMonth(view.year, view.month, -1);
  const gridFrom = `${left.year}-${String(left.month).padStart(2, "0")}-01`;
  const gridTo = addDays(`${shiftMonth(view.year, view.month, 1).year}-${String(shiftMonth(view.year, view.month, 1).month).padStart(2, "0")}-01`, -1);
  const { data: dots } = useQuery({
    queryKey: ["ops", "mail-days", gridFrom, gridTo],
    queryFn: () => fetchMailDays(gridFrom, gridTo),
    enabled: open && apiOnline,
    staleTime: 60_000,
  });

  const win = draftWindow(draft);
  const check = win ? checkWindow(win, now) : null;
  const pendingEnd = draft.preset !== "since_last" && Boolean(draft.from) && !draft.to;
  const startDay = draft.from?.slice(0, 10) ?? null;
  const endCap = startDay ? lastEndDay(startDay, today) : today;

  // 预计拉取约 N 封 (debounced; the server caches a minute).
  const estKey = win && check?.ok ? `${win.from}|${win.to}|${prefs.unreadOnly ? 1 : 0}|${prefs.mailboxId ?? ""}` : "";
  useEffect(() => {
    if (!open || !estKey || !win || !apiOnline) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      void countMailWindow(win, { unreadOnly: prefs.unreadOnly, mailboxId: prefs.mailboxId }, ctl.signal).then((r) => {
        if (!ctl.signal.aborted) setEstimate({ key: estKey, count: r?.count ?? null, missing: r?.missing ?? 0 });
      });
    }, 450);
    return () => {
      ctl.abort();
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, estKey, apiOnline]);

  function pickPreset(p: MailPreset) {
    if (p === "custom") {
      setDraft((d) => ({ ...d, preset: "custom" }));
      return;
    }
    const w = presetWindow(p, now);
    setDraft({ preset: p, from: w?.from ?? null, to: w?.to ?? null });
    if (w) {
      const a = w.to.slice(0, 10);
      setView({ year: Number(a.slice(0, 4)), month: Number(a.slice(5, 7)) });
    }
  }

  function pickDay(day: string) {
    if (day > today) return;
    setDraft((d) => {
      const from = d.from?.slice(0, 10);
      if (d.preset === "since_last" || !from || d.to) return { preset: "custom", from: `${day}T00:00`, to: null };
      if (day < from) return { preset: "custom", from: `${day}T00:00`, to: null };
      if (day > lastEndDay(from, today)) return d;
      return { preset: "custom", from: d.from, to: `${day}T23:59` };
    });
  }

  function setField(which: "from" | "to", value: string) {
    if (!value || shMs(value) === null) return;
    setDraft((d) => ({ ...d, preset: "custom", [which]: value }));
    // Show the month the typed end falls in.
    if (which === "to") setView({ year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)) });
  }

  function apply() {
    if (draft.preset === "since_last") onApply({ preset: "since_last", window: null });
    else if (win && check?.ok) onApply({ preset: draft.preset, window: draft.preset === "custom" ? win : null });
    else return;
    setOpen(false);
  }

  const canApply = draft.preset === "since_last" || Boolean(check?.ok);
  const fix90 = win && check && !check.ok && check.reason === "too_long" ? lastDaysWindow(win) : null;
  const parts = fix90 && win ? splitWindow(win) : [];

  let estLine = "预计拉取：—";
  if (draft.preset === "since_last") estLine = sinceLast ? `从 ${sinceLast} 之后的邮件接着拉` : "第一次拉取：收件箱里最新的邮件";
  else if (pendingEnd) estLine = "再点一下结束日期";
  else if (check?.ok && apiOnline) {
    if (estimate?.key === estKey) estLine = estimate.count === null ? "预计拉取：—（暂时连不上邮箱）" : `预计拉取约 ${estimate.count} 封邮件${estimate.missing ? `（${estimate.missing} 个邮箱没数到）` : ""}`;
    else estLine = "正在估算邮件数…";
  }

  function cell(day: string | null, i: number) {
    if (!day) return <span key={`b${i}`} className="mrp-day" data-blank="true" />;
    const future = day > today;
    const over = !future && Boolean(startDay) && (pendingEnd || check?.ok === false) && day > endCap;
    const from = draft.from?.slice(0, 10);
    const to = draft.to?.slice(0, 10);
    const inRange = Boolean(from && to && day >= from && day <= to);
    const edge = day === from ? "start" : day === to ? "end" : undefined;
    const n = dots?.[day] ?? 0;
    const label = `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日${n ? `，收到 ${n} 封转运邮件` : ""}${future ? "（未来日期不可选）" : over ? `（距起点超过 ${MAIL_WINDOW_MAX_DAYS} 天）` : ""}`;
    return (
      <button
        key={day}
        type="button"
        className="mrp-day"
        data-in={inRange || undefined}
        data-edge={edge}
        data-today={day === today || undefined}
        data-over={over || undefined}
        disabled={future || (over && pendingEnd)}
        aria-pressed={Boolean(edge) || undefined}
        aria-label={label}
        title={label}
        onClick={() => pickDay(day)}
      >
        <span>{Number(day.slice(8))}</span>
        {n ? <i className="mrp-dot" aria-hidden="true" /> : null}
      </button>
    );
  }

  function month(y: number, m: number, side: "left" | "right") {
    const canNext = `${shiftMonth(y, m, 1).year}-${String(shiftMonth(y, m, 1).month).padStart(2, "0")}` <= today.slice(0, 7);
    return (
      <div className="mrp-month" data-side={side}>
        <div className="mrp-month-head">
          {side === "left" || direct ? (
            <button
              type="button"
              className={side === "left" ? "mrp-nav" : "mrp-nav mrp-nav-narrow"}
              aria-label="上个月"
              onClick={() => setView((v) => shiftMonth(v.year, v.month, -1))}
            >
              ‹
            </button>
          ) : (
            <span />
          )}
          <strong>
            {y} 年 {m} 月
          </strong>
          {side === "right" ? (
            <button
              type="button"
              className="mrp-nav"
              aria-label="下个月"
              disabled={!canNext}
              onClick={() => setView((v) => shiftMonth(v.year, v.month, 1))}
            >
              ›
            </button>
          ) : (
            <span />
          )}
        </div>
        <div className="mrp-grid" role="group" aria-label={`${y} 年 ${m} 月`}>
          {WEEK.map((w) => (
            <span key={w} className="mrp-week">
              {w}
            </span>
          ))}
          {monthGrid(y, m).map(cell)}
        </div>
      </div>
    );
  }

  const nowLocal = `${today}T23:59`;

  return (
    <div className={direct ? "mrp mrp-direct" : "mrp"} ref={rootRef}>
      <button
        type="button"
        className={direct ? "btn-secondary mrp-direct-trigger" : "mail-range mrp-trigger"}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={direct ? "选一段日期，把这段时间的邮件拉进来" : summary}
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        {direct ? (
          busy ? "拉取中…" : "按日期拉邮件"
        ) : (
          <>
            <span>拉取范围</span>
            <b className="mrp-summary">{summary}</b>
          </>
        )}
        <i className="mrp-caret" aria-hidden="true">
          {open ? "▴" : "▾"}
        </i>
      </button>

      {open ? (
        <div className="mrp-pop" role="dialog" aria-label="选择拉取范围" ref={popRef} style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
          <div className="mrp-body">
            <ul className="mrp-presets" role="listbox" aria-label="快捷范围">
              {MAIL_PRESETS.filter((p) => !direct || p !== "since_last").map((p) => (
                <li key={p}>
                  <button type="button" role="option" aria-selected={draft.preset === p} data-on={draft.preset === p || undefined} onClick={() => pickPreset(p)}>
                    <span>{MAIL_PRESET_LABEL[p]}</span>
                    {p === "since_last" && sinceLast ? <small>{sinceLast} 起</small> : null}
                  </button>
                </li>
              ))}
            </ul>

            <div className="mrp-main">
              <div className="mrp-months">
                {month(left.year, left.month, "left")}
                {month(view.year, view.month, "right")}
              </div>

              {pendingEnd && startDay ? (
                <p className="mrp-hint">
                  {endCap < today
                    ? `${Number(addDays(endCap, 1).slice(5, 7))} 月 ${Number(addDays(endCap, 1).slice(8))} 日起（距起点超过 ${MAIL_WINDOW_MAX_DAYS} 天）显示斜线底纹，不可作为终点`
                    : "再点一下结束日期；未来日期不可选"}
                </p>
              ) : null}

              {fix90 && check && !check.ok ? (
                <div className="mrp-error" role="alert">
                  <strong>{check.message}</strong>
                  <span>邮箱服务器单次最多返回约 {MAIL_WINDOW_MAX_DAYS} 天的邮件，请缩小范围，或分两次拉取</span>
                  <span className="mrp-error-actions">
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setDraft({ preset: "custom", from: fix90.from, to: fix90.to })}>
                      改为最近 {MAIL_WINDOW_MAX_DAYS} 天（{windowShort(fix90)}）
                    </button>
                    <button
                      type="button"
                      className="fwd-link"
                      onClick={() => {
                        setOpen(false);
                        onSplitPull(parts);
                      }}
                    >
                      {parts.length === 2 ? "分两次拉取" : `分 ${parts.length} 次拉取`}
                    </button>
                  </span>
                </div>
              ) : check && !check.ok && check.reason !== "too_long" ? (
                <p className="mrp-error" role="alert">
                  <strong>{check.message}</strong>
                </p>
              ) : null}

              <div className="mrp-fields">
                <label>
                  起：
                  <input
                    type="datetime-local"
                    value={draft.from ?? ""}
                    max={nowLocal}
                    disabled={draft.preset === "since_last"}
                    onChange={(e) => setField("from", e.target.value)}
                  />
                </label>
                <label>
                  止：
                  <input
                    type="datetime-local"
                    value={draft.to ?? ""}
                    max={nowLocal}
                    disabled={draft.preset === "since_last" || !draft.from}
                    onChange={(e) => setField("to", e.target.value)}
                  />
                </label>
              </div>
            </div>
          </div>

          <footer className="mrp-foot">
            <span className="mrp-est" role="status">
              {estLine}
            </span>
            <span className="mrp-actions">
              {onMailbox && mailboxes.length > 1 ? (
                <select
                  className="mrp-mailbox"
                  aria-label="拉哪个邮箱"
                  value={prefs.mailboxId ?? ""}
                  onChange={(e) => onMailbox(e.target.value || null)}
                >
                  <option value="">全部邮箱（{mailboxes.length} 个）</option>
                  {mailboxes.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              ) : null}
              {onUnreadOnly ? (
                <label className="mail-unread">
                  <input type="checkbox" checked={prefs.unreadOnly} onChange={(e) => onUnreadOnly(e.target.checked)} />
                  仅未读邮件
                </label>
              ) : null}
              <button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(false)}>
                取消
              </button>
              <button type="button" className="btn-primary btn-sm" disabled={!canApply} onClick={apply}>
                {!direct ? "应用" : win ? mailPullButtonLabel({ preset: "custom", window: win }) : "拉取"}
              </button>
            </span>
          </footer>
        </div>
      ) : null}
    </div>
  );
}

