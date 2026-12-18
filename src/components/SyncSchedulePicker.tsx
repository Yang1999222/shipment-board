import { useState } from "react";
import {
  saveSyncSchedule,
  type BoardSettings,
  type SyncScheduleConfig,
} from "../lib/settingsApi.ts";
import { formatSyncClock } from "../lib/syncHealth.ts";

const WEEKDAYS = [
  [1, "一"],
  [2, "二"],
  [3, "三"],
  [4, "四"],
  [5, "五"],
  [6, "六"],
  [7, "日"],
] as const;

const MODES: { id: SyncScheduleConfig["mode"]; label: string }[] = [
  { id: "times", label: "每天定时" },
  { id: "interval", label: "按间隔" },
  { id: "off", label: "不定时" },
];

function intervalLabel(m: number) {
  return m % 60 === 0 ? `每 ${m / 60} 小时` : `每 ${m} 分钟`;
}

/** "2026-12-20T09:30" → 「12 月 20 日 周日 09:30」 */
function dateSlotLabel(s: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(s);
  if (!m) return s;
  const wd = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return `${Number(m[2])} 月 ${Number(m[3])} 日 周${"日一二三四五六"[wd]} ${m[4]}`;
}

/** Now in Shanghai as "YYYY-MM-DDTHH:MM" (min of the date-time input). */
function shanghaiNowInput(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 16);
}

/**
 * 设置 → 同步时间 (v2.4.0): when the server runs the system sync (mail →
 * 查件 → 汇率 → 镜像). Saved with one button; the server re-plans at once.
 */
export function SyncSchedulePicker({
  settings,
  onSaved,
}: {
  settings: BoardSettings;
  onSaved: (next: BoardSettings) => void;
}) {
  const sync = settings.sync;
  const [draft, setDraft] = useState<SyncScheduleConfig | null>(sync?.config ?? null);
  const [newTime, setNewTime] = useState("12:00");
  const [newDate, setNewDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!sync || !draft) {
    return <p className="field-hint">服务端版本较旧，还不能设置同步时间。请先升级看板。</p>;
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(sync.config);
  const nowInput = shanghaiNowInput();
  const set = (patch: Partial<SyncScheduleConfig>) => {
    setMsg(null);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };

  function addTime() {
    if (!/^\d{2}:\d{2}$/.test(newTime) || draft!.times.includes(newTime)) return;
    if (draft!.times.length >= sync!.maxTimes) {
      setMsg({ ok: false, text: `每天最多 ${sync!.maxTimes} 个时间` });
      return;
    }
    set({ times: [...draft!.times, newTime].sort() });
  }

  function addDate() {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(newDate)) {
      setMsg({ ok: false, text: "先选好日期和时间" });
      return;
    }
    if (newDate <= nowInput) {
      setMsg({ ok: false, text: "这个时间已经过了，请选以后的时间" });
      return;
    }
    if (draft!.dates.includes(newDate)) return;
    if (draft!.dates.length >= sync!.maxDates) {
      setMsg({ ok: false, text: `指定时间最多 ${sync!.maxDates} 个` });
      return;
    }
    set({ dates: [...draft!.dates, newDate].sort() });
    setNewDate("");
  }

  function toggleDay(d: number) {
    const has = draft!.weekdays.includes(d);
    set({ weekdays: has ? draft!.weekdays.filter((x) => x !== d) : [...draft!.weekdays, d].sort() });
  }

  async function save(config: SyncScheduleConfig | null) {
    setBusy(true);
    setMsg(null);
    try {
      const next = await saveSyncSchedule(config);
      onSaved(next);
      setDraft(next.sync?.config ?? null);
      const n = next.sync;
      setMsg({
        ok: true,
        text: n?.nextAt
          ? `已保存：${n.label}。下次同步 ${formatSyncClock(n.nextAt)}。`
          : `已保存：${n?.label ?? "不定时"}。现在没有安排自动同步，可随时手动同步。`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  const invalid =
    draft.mode === "times" && (draft.times.length === 0 || draft.weekdays.length === 0)
      ? draft.times.length === 0
        ? "每天定时至少要有一个时间"
        : "至少选一天"
      : null;

  return (
    <div className="sync-sched">
      <p className="sync-sched-now" role="status">
        现在：<strong>{sync.label}</strong>
        {sync.nextAt ? ` · 下次 ${formatSyncClock(sync.nextAt)}` : " · 没有安排自动同步"}
        {sync.source === "env" ? " · 来自 .env，在这里改了以这里为准" : ""}
      </p>

      <div className="sync-sched-modes" role="radiogroup" aria-label="同步方式">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={draft.mode === m.id}
            onClick={() => set({ mode: m.id })}
          >
            {m.label}
          </button>
        ))}
      </div>

      {draft.mode === "interval" ? (
        <label className="field">
          <span>多久同步一次</span>
          <select value={draft.everyMinutes} onChange={(e) => set({ everyMinutes: Number(e.target.value) })}>
            {sync.intervalChoices.map((m) => (
              <option key={m} value={m}>
                {intervalLabel(m)}
              </option>
            ))}
          </select>
          <span className="field-hint">从上一次同步开始算；手动同步过也会往后推。</span>
        </label>
      ) : null}

      {draft.mode === "times" ? (
        <>
          <div className="sync-sched-block">
            <span className="sync-sched-label">时间（北京时间）</span>
            <ul className="sync-sched-chips">
              {draft.times.map((t) => (
                <li key={t}>
                  {t}
                  <button
                    type="button"
                    aria-label={`去掉 ${t}`}
                    onClick={() => set({ times: draft.times.filter((x) => x !== t) })}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            <div className="sync-sched-add">
              <input
                type="time"
                aria-label="新时间"
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
              />
              <button type="button" className="btn-secondary btn-sm" onClick={addTime}>
                添加时间
              </button>
            </div>
          </div>
          <div className="sync-sched-block">
            <span className="sync-sched-label">哪几天</span>
            <div className="sync-sched-days" role="group" aria-label="星期">
              {WEEKDAYS.map(([d, name]) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={draft.weekdays.includes(d)}
                  onClick={() => toggleDay(d)}
                >
                  {name}
                </button>
              ))}
              <button type="button" className="btn-ghost btn-sm" onClick={() => set({ weekdays: [1, 2, 3, 4, 5, 6, 7] })}>
                每天
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => set({ weekdays: [1, 2, 3, 4, 5] })}>
                工作日
              </button>
            </div>
          </div>
        </>
      ) : null}

      <div className="sync-sched-block">
        <span className="sync-sched-label">另外在这些日期时间各同步一次</span>
        {draft.dates.length ? (
          <ul className="sync-sched-chips">
            {draft.dates.map((d) => (
              <li key={d} data-past={d <= nowInput ? "1" : undefined}>
                {dateSlotLabel(d)}
                {d <= nowInput ? "（已过）" : ""}
                <button
                  type="button"
                  aria-label={`去掉 ${dateSlotLabel(d)}`}
                  onClick={() => set({ dates: draft.dates.filter((x) => x !== d) })}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="field-hint">还没有。比如月底对账前、大促发货日。</p>
        )}
        <div className="sync-sched-add">
          <input
            type="datetime-local"
            aria-label="指定日期时间"
            min={nowInput}
            value={newDate}
            onChange={(e) => setNewDate(e.target.value)}
          />
          <button type="button" className="btn-secondary btn-sm" onClick={addDate}>
            添加
          </button>
        </div>
      </div>

      <p className="field-hint">
        时间都按北京时间。到点时看板要开着（没点「关闭看板」，也没关黑色窗口）；电脑关着或睡眠错过的时间，开机后 6 小时内会补同步一次。
      </p>

      <div className="sync-sched-actions">
        <button
          type="button"
          className="btn-primary btn-sm"
          disabled={busy || !dirty || Boolean(invalid)}
          onClick={() => void save(draft)}
        >
          {busy ? "保存中…" : "保存同步时间"}
        </button>
        {dirty ? (
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setDraft(sync.config)}>
            撤销修改
          </button>
        ) : null}
        {sync.source === "settings" ? (
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void save(null)}>
            恢复默认
          </button>
        ) : null}
        {invalid ? <span className="field-hint field-hint-error">{invalid}</span> : null}
      </div>

      {msg ? (
        <p className={`form-msg ${msg.ok ? "form-msg-ok" : "form-msg-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
