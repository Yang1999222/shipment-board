import { useState } from "react";
import { fetchHealth, waitForRestart } from "../lib/backupsApi.ts";
import { fetchUpdateStatus, newerUpdate, startBoardUpgrade, type BoardSettings, type UpdateStatus } from "../lib/settingsApi.ts";
import { formatSyncClock } from "../lib/syncHealth.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

/**
 * 设置 → 版本更新 (v2.6.0): check GitHub for a newer release and upgrade
 * from the page. The server switches the code; the launcher installs, builds
 * and restarts; this page waits and reloads. Same checks and the same
 * automatic data backup as 升级看板.bat.
 */
export function UpdatePanel({ settings, looking = false }: { settings: BoardSettings; /** 打开设置页时正在自动查 */ looking?: boolean }) {
  const [mine, setStatus] = useState<UpdateStatus | null>(null);
  const status = newerUpdate(settings.update, mine);
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [phase, setPhase] = useState<"idle" | "starting" | "waiting" | "slow">("idle");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!settings.update) {
    return <p className="field-hint">这个版本的服务端还不支持在页面上升级：关掉看板后双击「升级看板.bat」。</p>;
  }

  async function check() {
    setChecking(true);
    setMsg(null);
    try {
      const r = await fetchUpdateStatus("now");
      setStatus(r.update);
      if (r.update.error) setMsg({ ok: false, text: r.update.error });
      else if (!r.update.available) setMsg({ ok: true, text: `已经是最新版本 v${r.update.current}。` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setChecking(false);
    }
  }

  /** 点「升级」先重新查一次：上次检查可能是半天前，不能装成那时候的旧版本（v3.3.0）。 */
  async function ask() {
    setChecking(true);
    setMsg(null);
    try {
      const r = await fetchUpdateStatus("now");
      setStatus(r.update);
      if (r.update.error) setMsg({ ok: false, text: r.update.error });
      else if (r.update.canUpgrade) setAsking(true);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setChecking(false);
    }
  }

  async function upgrade() {
    if (!status?.latest) return;
    setAsking(false);
    setPhase("starting");
    setMsg(null);
    try {
      const before = (await fetchHealth())?.boot;
      await startBoardUpgrade(status.latest);
      setPhase("waiting");
      // install + build on a slow computer can take several minutes
      const back = await waitForRestart(before, 15 * 60_000);
      if (back) {
        window.location.reload();
        return;
      }
      setPhase("slow");
    } catch (err) {
      setPhase("idle");
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  }

  const s = status!;
  const busy = phase !== "idle";

  return (
    <div className="update-panel">
      <p className="update-now">
        当前版本 <strong>v{s.current}</strong>
        {s.checkedAt ? ` · 上次检查 ${formatSyncClock(s.checkedAt)}` : " · 还没检查过"}
        {looking && !checking ? " · 正在看有没有新版本…" : ""}
      </p>

      {s.available && s.latest ? (
        <div className="update-new" role="status">
          <p>
            有新版本 <strong>v{s.latest}</strong>
            {s.notesUrl ? (
              <>
                {" · "}
                <a href={s.notesUrl} target="_blank" rel="noopener noreferrer">
                  在 GitHub 看完整说明 ↗
                </a>
              </>
            ) : null}
          </p>
          {s.notes.length ? (
            <ul className="update-notes">
              {s.notes.map((n) => (
                <li key={n.version}>
                  <span className="update-ver">v{n.version}</span>
                  {n.date ? <span className="update-date">{n.date}</span> : null}
                  <span>{n.title}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {s.available && s.blockers.length ? (
        <ul className="update-blockers" role="alert">
          {s.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      ) : null}

      {phase === "waiting" || phase === "starting" ? (
        <p className="form-msg" role="status" aria-live="polite">
          {phase === "starting"
            ? "正在切换到新版本…"
            : `正在升级到 v${s.latest}：看板会先备份数据，再安装依赖、准备页面并重启，可能要几分钟。好了页面会自动刷新，这期间别关看板。`}
        </p>
      ) : null}
      {phase === "slow" ? (
        <p className="form-msg form-msg-error" role="alert">
          升级比平时慢：稍等几分钟再刷新这个页面（在后台运行时，进度记在项目文件夹的 data/launcher.log 里）；还是打不开，就双击「物流看板」重新打开。
        </p>
      ) : null}

      <div className="update-actions">
        <button type="button" className="btn-secondary btn-sm" disabled={checking || busy} onClick={() => void check()}>
          {checking ? "检查中…" : "检查更新"}
        </button>
        {s.canUpgrade && s.latest ? (
          <button type="button" className="btn-primary btn-sm" disabled={busy || checking} onClick={() => void ask()}>
            升级到 v{s.latest}
          </button>
        ) : null}
      </div>

      <p className="field-hint">
        升级前会自动备份一份数据（备份文件夹 / safety）。升级后不满意，可以关掉看板双击「回到上个版本.bat」。看板开着时每 12 小时会自己检查一次，打开设置页时也会查。
      </p>

      {msg ? (
        <p className={`form-msg ${msg.ok ? "form-msg-ok" : "form-msg-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}

      {asking && s.latest ? (
        <ConfirmDialog
          title={`升级到 v${s.latest}？`}
          confirmLabel="开始升级"
          onCancel={() => setAsking(false)}
          onConfirm={() => void upgrade()}
        >
          <p>
            看板会重启几分钟：先自动备份数据，再下载需要的依赖、准备页面。期间页面打不开是正常的，好了会自动刷新。
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
