import { mailProgress, mailTroubles } from "../lib/mailApi.ts";
import type { MailTarget } from "../lib/mailNav.ts";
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
  const mailboxes = (view?.mailboxes ?? []).filter((m) => m.enabled && m.state !== "no_auth");
  // 选好的邮箱后来停用或删掉了：回到全部
  const shown = { ...prefs, mailboxId: mailboxes.some((m) => m.id === prefs.mailboxId) ? prefs.mailboxId : null };
  return (
    <MailRangePicker
      direct
      prefs={shown}
      mailboxes={mailboxes}
      onMailbox={(mailboxId) => mail.savePrefs({ ...shown, mailboxId })}
      disabled={disabled || !view || mail.busy}
      busy={mail.busy}
      apiOnline
      lastPullAt={last ? last.finishedAt || last.startedAt : null}
      onUnreadOnly={(unreadOnly) => mail.savePrefs({ ...shown, unreadOnly })}
      onApply={(next) => {
        const use = { ...shown, ...next };
        mail.savePrefs(use);
        void mail.pull({ use });
      }}
      onSplitPull={(windows) => void mail.pull({ windows, use: shown })}
    />
  );
}

/** 同步栏下面一行：拉取进度、哪个邮箱出错、拉取结果、去看刚拉进来的那几封。 */
export function HomeMailPullStatus({ mail, onOpenSettings, onOpenMail }: { mail: MailPull; onOpenSettings?: () => void; onOpenMail?: (target: MailTarget) => void }) {
  const { view, running, pulling, msg, pulled } = mail;
  const progress = mailProgress(running);
  const troubles = mailTroubles(view);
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
      ) : troubles.length ? (
        <p className="form-msg" role="alert">
          {troubles.map((t) => t.text).join("；")}。{view?.state === "some_failed" ? "别的邮箱照常读。" : null}
          <button type="button" className="fwd-link" onClick={onOpenSettings}>
            去处理
          </button>
        </p>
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
          {pulled && onOpenMail && !mail.busy ? (
            <button type="button" className="fwd-link" onClick={() => onOpenMail({ run: pulled.runId })}>
              {pulled.label}
            </button>
          ) : null}
        </p>
      ) : null}
    </>
  );
}
