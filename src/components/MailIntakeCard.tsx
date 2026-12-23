import { MailRangePicker } from "./MailRangePicker.tsx";
import { mailPullButtonLabel, mailLastLine, mailPill, mailProgress, mailShortTime, mailTroubles } from "../lib/mailApi.ts";
import { useMailPull } from "../lib/useMailPull.ts";

const COPY = "自动抓取转运商通知邮件，提取国际段或国内段回传单号与清关变更。";

/**
 * v2.20.0 录入与运维 ·「邮件接入解析」card (Stitch「邮件接入状态」):
 * 拉取中 (progress + 停止拉取) / 需重新授权 / 连接失败 / 未连接 / 已连接.
 * The mailbox and authorization code: 设置 →「数据接入」(v2.27.0, sealed,
 * write-only) or .env; buttons that need them open that settings section.
 */
export function MailIntakeCard({
  apiOnline,
  onSynced,
  onOpenSettings,
}: {
  apiOnline: boolean;
  onSynced?: () => void | Promise<void>;
  onOpenSettings?: () => void;
}) {
  const { view, error, running, pulling, busy, prefs, savePrefs, msg, pull, stop } = useMailPull({
    enabled: apiOnline,
    remember: true,
    onSynced,
  });

  const state = !apiOnline ? "offline" : view?.state ?? "idle";
  const pill = mailPill(state, view?.lastRun?.errorKind);
  const configured = Boolean(view?.mail.configured);
  const progress = mailProgress(running);
  const lastRun = view?.lastRun;
  const troubles = mailTroubles(view);
  const who = view?.mail.userMasked ? `${view.mail.userMasked}${view.mail.active > 1 ? ` 等 ${view.mail.active} 个邮箱` : ""}` : "";
  const sinceLast = view?.lastSuccess ? mailShortTime(view.lastSuccess.finishedAt || view.lastSuccess.startedAt) : "";
  const controlsOff = !apiOnline || !configured || busy;

  return (
    <article className="tools-intake-card mail-card" data-state={state} aria-labelledby="mail-card-title">
      <header className="tools-intake-head">
        <h2 id="mail-card-title">邮件接入解析</h2>
        <span
          className="mail-pill"
          data-tone={pill.tone}
          title={who ? `${who}${sinceLast ? ` · 上次成功 ${sinceLast}` : ""}` : undefined}
        >
          <span className="mail-pill-dot" aria-hidden="true" />
          {pill.label}
        </span>
      </header>

      <p className="tools-intake-copy">
        {state === "not_configured" ? "连接邮箱后可自动识别转运通知中的单号与清关变更。" : COPY}
      </p>

      {error && apiOnline ? (
        <p className="mail-bar" data-tone="error" role="alert">
          {error instanceof Error ? error.message : String(error)}
        </p>
      ) : null}

      {state === "running" || (pulling && !running) ? (
        <div className="mail-progress" role="status">
          <div className="mail-progress-head">
            <span>{running ? progress.text : "正在开始…"}</span>
            <span className="mono">{progress.percent}</span>
          </div>
          <div className="mail-progress-bar" aria-hidden="true">
            <span style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
          </div>
        </div>
      ) : null}

      {state !== "running" && troubles.length ? (
        <div className="mail-bar" data-tone="warn" role="alert">
          <strong>
            {troubles.length} 个邮箱有问题{state === "some_failed" ? "，别的照常读" : ""}
          </strong>
          {troubles.map((t) => (
            <div key={t.id}>
              {t.text}
              {t.error ? (
                <details>
                  <summary>查看错误详情</summary>
                  <code>{t.error}</code>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {state === "auth_failed" && !troubles.length ? (
        <div className="mail-bar" data-tone="warn" role="alert">
          <strong>{view?.autoPaused ? "邮箱登录失败，自动拉取已暂停" : "邮箱登录失败"}</strong>
          <span>
            {view?.mail.source === "env"
              ? "授权码在 .env 的 MAIL_AUTH_CODE，改好后重启看板；也可以到「设置 → 数据接入」直接填。"
              : "到邮箱网页版重新生成授权码，点「重新授权」在设置页更换后保存；也可以先点「重试」。"}
          </span>
          {lastRun?.error ? (
            <details>
              <summary>查看错误详情</summary>
              <code>{lastRun.error}</code>
            </details>
          ) : null}
        </div>
      ) : null}

      {state === "failed" && !troubles.length ? (
        <div className="mail-bar" data-tone="error" role="alert">
          <strong>
            {lastRun?.errorKind === "network" ? "无法连接邮件服务器" : "拉取失败"}
            {lastRun ? ` · ${mailShortTime(lastRun.finishedAt || lastRun.startedAt)}` : ""}
          </strong>
          {lastRun?.error ? (
            <details open>
              <summary>查看错误详情</summary>
              <code>{lastRun.error}</code>
            </details>
          ) : null}
        </div>
      ) : null}

      <div className="mail-options" data-off={controlsOff ? "true" : undefined}>
        <MailRangePicker
          prefs={prefs}
          disabled={controlsOff}
          apiOnline={apiOnline}
          lastPullAt={view?.lastSuccess ? view.lastSuccess.finishedAt || view.lastSuccess.startedAt : null}
          onApply={(next) => savePrefs({ ...prefs, ...next })}
          onSplitPull={(windows) => void pull({ windows })}
        />
        <label className="mail-unread">
          <input
            type="checkbox"
            checked={prefs.unreadOnly}
            disabled={controlsOff}
            onChange={(e) => savePrefs({ ...prefs, unreadOnly: e.target.checked })}
          />
          仅未读邮件
        </label>
      </div>

      <footer className="tools-intake-foot mail-foot">
        <span className="mail-last">{view ? mailLastLine(view) : apiOnline ? "读取中…" : "服务端离线"}</span>
        <span className="mail-card-actions">
          {state === "running" ? (
            <button type="button" className="btn-secondary btn-sm" disabled={running?.stopRequested} onClick={() => void stop()}>
              {running?.stopRequested ? "正在停止…" : "停止拉取"}
            </button>
          ) : state === "not_configured" ? (
            <button type="button" className="btn-primary btn-sm" onClick={onOpenSettings}>
              连接邮箱
            </button>
          ) : state === "auth_failed" ? (
            <>
              <button type="button" className="fwd-link" disabled={busy} onClick={() => void pull()}>
                重试
              </button>
              <button type="button" className="btn-primary btn-sm" onClick={onOpenSettings}>
                重新授权
              </button>
            </>
          ) : state === "failed" || state === "some_failed" ? (
            <>
              <button type="button" className="fwd-link" onClick={onOpenSettings}>
                检查设置
              </button>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void pull()}>
                {state === "some_failed" ? mailPullButtonLabel(prefs) : "重试"}
              </button>
            </>
          ) : (
            <button type="button" className="btn-primary btn-sm" disabled={!apiOnline || busy} aria-busy={busy || undefined} onClick={() => void pull()}>
              {busy ? "拉取中…" : mailPullButtonLabel(prefs)}
            </button>
          )}
        </span>
      </footer>
      {msg ? (
        <p className="mail-msg" role="status">
          {msg}
        </p>
      ) : null}
    </article>
  );
}
