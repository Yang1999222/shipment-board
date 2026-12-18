import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { MailWindow } from "../domain/mailWindow.ts";
import { windowShort } from "../domain/mailWindow.ts";
import { MailRangePicker } from "./MailRangePicker.tsx";
import {
  fetchMailState,
  mailPullButtonLabel,
  mailLastLine,
  mailPill,
  mailProgress,
  mailPullSummary,
  mailShortTime,
  mailStateKey,
  prefsWindow,
  pullMail,
  readMailPullPrefs,
  stopMailSync,
  writeMailPullPrefs,
  type MailPullPrefs,
  type MailPullResult,
} from "../lib/mailApi.ts";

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
  const qc = useQueryClient();
  const [pulling, setPulling] = useState(false);
  const [msg, setMsg] = useState("");
  const [prefs, setPrefs] = useState(readMailPullPrefs);
  const { data: view, error } = useQuery({
    queryKey: mailStateKey,
    queryFn: fetchMailState,
    enabled: apiOnline,
    refetchInterval: (q) => (pulling || q.state.data?.running ? 1000 : 30_000),
  });

  const state = !apiOnline ? "offline" : view?.state ?? "idle";
  const pill = mailPill(state, view?.lastRun?.errorKind);
  const running = view?.running ?? null;
  const busy = pulling || Boolean(running);
  const configured = Boolean(view?.mail.configured);
  const progress = mailProgress(running);
  const lastRun = view?.lastRun;
  const sinceLast = view?.lastSuccess ? mailShortTime(view.lastSuccess.finishedAt || view.lastSuccess.startedAt) : "";
  const controlsOff = !apiOnline || !configured || busy;

  function savePrefs(next: MailPullPrefs) {
    setPrefs(next);
    writeMailPullPrefs(next);
  }

  async function pull(windows?: MailWindow[]) {
    setPulling(true);
    setMsg("");
    // Let the poll see the run start.
    setTimeout(() => void qc.invalidateQueries({ queryKey: mailStateKey }), 300);
    try {
      if (windows && windows.length > 1) {
        // v2.34.0 分两次拉取: one window after another, oldest first.
        const sum = { fetched: 0, inserted: 0, duplicates: 0, recognized: 0, review: 0 };
        let done = 0;
        let last: MailPullResult | null = null;
        for (const w of windows) {
          setMsg(`分 ${windows.length} 次拉取：正在拉第 ${done + 1} 次（${windowShort(w)}）…`);
          last = await pullMail({ window: w, unreadOnly: prefs.unreadOnly });
          if (!last.ok || last.deferred) break;
          done += 1;
          sum.fetched += last.fetched ?? 0;
          sum.inserted += last.inserted ?? 0;
          sum.duplicates += last.duplicates ?? 0;
          sum.recognized += last.recognized ?? 0;
          sum.review += last.review ?? 0;
          await qc.invalidateQueries({ queryKey: mailStateKey });
          if (last.stopped) break;
        }
        const whole = done === windows.length && !last?.stopped;
        const tail = mailPullSummary({ ok: true, ...sum }).replace(/^拉取完成：/, "");
        setMsg(
          whole
            ? `分 ${windows.length} 次拉取完成：${tail}`
            : `拉了 ${done} / ${windows.length} 次${last && !last.ok ? `，第 ${done + 1} 次失败：${last.message || "拉取失败"}` : last?.deferred ? `，${last.message || "其余已排队"}` : "，已停止"}${done ? `（${tail}）` : ""}`,
        );
        if (done) await onSynced?.();
        return;
      }
      const r = await pullMail({ window: windows?.[0] ?? prefsWindow(prefs), unreadOnly: prefs.unreadOnly });
      setMsg(r.ok ? mailPullSummary(r) : r.message || "");
      if (r.ok) await onSynced?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPulling(false);
      await qc.invalidateQueries({ queryKey: mailStateKey });
    }
  }

  async function stop() {
    const r = await stopMailSync().catch(() => null);
    if (r && !r.stopping) setMsg(r.message);
    await qc.invalidateQueries({ queryKey: mailStateKey });
  }

  return (
    <article className="tools-intake-card mail-card" data-state={state} aria-labelledby="mail-card-title">
      <header className="tools-intake-head">
        <h2 id="mail-card-title">邮件接入解析</h2>
        <span
          className="mail-pill"
          data-tone={pill.tone}
          title={view?.mail.userMasked ? `${view.mail.userMasked}${sinceLast ? ` · 上次成功 ${sinceLast}` : ""}` : undefined}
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

      {state === "auth_failed" ? (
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

      {state === "failed" ? (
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
          onSplitPull={(windows) => void pull(windows)}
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
          ) : state === "failed" ? (
            <>
              <button type="button" className="fwd-link" onClick={onOpenSettings}>
                检查设置
              </button>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void pull()}>
                重试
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
