import { mailProgress } from "../lib/mailApi.ts";
import type { MailPull } from "../lib/useMailPull.ts";
import { MailRangePicker } from "./MailRangePicker.tsx";

/** 主界面同步栏 ·「按日期拉邮件」：选好日期直接拉（v3，从「录入与运维」搬来的入口）。 */
export function HomeMailPullButton({ mail, disabled, onOpenSettings }: { mail: MailPull; disabled: boolean; onOpenSettings?: () => void }) {
  const { view, prefs } = mail;
  if (view && !view.mail.configured) {
    return (
      <button type="button" className="btn-secondary" onClick={onOpenSettings}>
        连接邮箱
      </button>
    );
  }
  const last = view?.lastSuccess;
  return (
    <MailRangePicker
      direct
      prefs={prefs}
      disabled={disabled || !view || mail.busy}
      busy={mail.busy}
      apiOnline
      lastPullAt={last ? last.finishedAt || last.startedAt : null}
      onUnreadOnly={(unreadOnly) => mail.savePrefs({ ...prefs, unreadOnly })}
      onApply={(next) => {
        const use = { ...prefs, ...next };
        mail.savePrefs(use);
        void mail.pull({ use });
      }}
      onSplitPull={(windows) => void mail.pull({ windows })}
    />
  );
}

/** 同步栏下面一行：拉取进度、登录失败、拉取结果。 */
export function HomeMailPullStatus({ mail, onOpenSettings }: { mail: MailPull; onOpenSettings?: () => void }) {
  const { view, running, pulling, msg } = mail;
  const progress = mailProgress(running);
  return (
    <>
      {mail.busy ? (
        <div className="mail-progress home-mail-progress" role="status">
          <div className="mail-progress-head">
            <span>{running ? progress.text : "正在开始…"}</span>
            <span className="mono">{progress.percent}</span>
            {running ? (
              <button type="button" className="fwd-link" disabled={running.stopRequested} onClick={() => void mail.stop()}>
                停止拉取
              </button>
            ) : null}
          </div>
          <div className="mail-progress-bar" aria-hidden="true">
            <span style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
          </div>
        </div>
      ) : view?.state === "auth_failed" ? (
        <p className="form-msg" role="alert">
          {view.autoPaused ? "邮箱登录失败，自动拉取已暂停。" : "邮箱登录失败。"}
          <button type="button" className="fwd-link" onClick={onOpenSettings}>
            重新授权
          </button>
        </p>
      ) : null}
      {msg && !(pulling && !running) ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </>
  );
}
