import { useState } from "react";
import { pollLabel, saveTrackPoll, type BoardSettings } from "../lib/settingsApi.ts";

/** 自动查件频率: saved at once; the server re-arms its poller without a restart. */
export function TrackPollPicker({
  settings,
  onSaved,
  id = "track-poll",
}: {
  settings: BoardSettings;
  onSaved: (next: BoardSettings) => void;
  id?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const current = settings.track.pollMinutes;
  const choices = settings.track.choices.includes(current)
    ? settings.track.choices
    : [...settings.track.choices, current].sort((a, b) => a - b);

  async function change(value: number) {
    setBusy(true);
    setMsg(null);
    try {
      const next = await saveTrackPoll(value);
      onSaved(next);
      setMsg({
        ok: true,
        text: value ? `已开启：${pollLabel(value)}查一次在途运单。` : "已关闭自动查件。",
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="track-poll-picker">
      <label className="field" htmlFor={id}>
        <span>多久查一次</span>
        <select id={id} value={current} disabled={busy} onChange={(e) => void change(Number(e.target.value))}>
          {choices.map((m) => (
            <option key={m} value={m}>
              {pollLabel(m)}
            </option>
          ))}
        </select>
      </label>
      <p className="field-hint">
        开启后，看板开着时会定时查询所有在途运单，结果进「物流动态检测」。另外「同步时间」里安排的系统同步也会查一次。
        {settings.track.source === "env" ? " 当前值来自 .env，在这里改了以这里为准。" : ""}
      </p>
      {msg ? (
        <p className={`form-msg ${msg.ok ? "form-msg-ok" : "form-msg-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
