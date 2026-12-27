import { useEffect, useRef, useState, type ReactNode } from "react";
import { TASK_PROVIDER_LABEL, type TaskProvider, type TaskProviderStatus, type TaskSyncStatus } from "../../shared/contracts/taskSync.ts";
import { startGoogleConnect } from "../lib/googleApi.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { openBlankPopup, safeExternalUrl } from "../lib/safeUrl.ts";
import { stoppableWait } from "../lib/stoppableWait.ts";
import { connectFeishu, disconnectTasks, fetchTaskSync, saveFeishuApp, saveNotion, setTaskSyncEnabled, syncSummary, syncTasksNow } from "../lib/taskSyncApi.ts";

const OAUTH_HOSTS = ["accounts.feishu.cn", "accounts.google.com"] as const;
const WAIT_MS = 5 * 60_000;
const onThisComputer = () => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(window.location.hostname);

/** 设置 →「待办对接」：飞书、Notion、Google Tasks 的待办拉进看板，完成和截止两边同步。 */
export function TaskSyncSettings({ onChanged }: { onChanged?: () => void | Promise<void> }) {
  const [status, setStatus] = useState<TaskSyncStatus | null>(null);
  const [busy, setBusy] = useState<TaskProvider | null>(null);
  const [msg, setMsg] = useState<{ provider: TaskProvider; text: string; ok: boolean } | null>(null);
  const [loadError, setLoadError] = useState("");
  /** 正在等哪家的授权；同意页关掉了页面也不知道，要能自己停下 */
  const [waiting, setWaiting] = useState<TaskProvider | null>(null);
  const stopWaiting = useRef<() => void>(() => {});
  const [appId, setAppId] = useState("");
  const [secret, setSecret] = useState("");
  const [token, setToken] = useState("");
  const [database, setDatabase] = useState("");

  // 正在同步时两秒看一次，免得「正在同步」停在那里半分钟
  const syncing = Boolean(status?.providers.some((p) => p.syncing));
  useEffect(() => {
    let live = true;
    const load = () =>
      fetchTaskSync().then((r) => {
        if (!live) return;
        if (r.status) setStatus(r.status);
        setLoadError(r.ok ? "" : r.message || "读取失败");
      });
    if (!syncing) void load();
    const t = setInterval(load, syncing ? 2_000 : 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [syncing]);

  if (!status) return <p className="field-hint">{loadError || "加载中…"}</p>;

  /** 做一件事：禁用按钮、更新状态、说结果。 */
  async function act<R extends { ok: boolean; message?: string; status?: TaskSyncStatus }>(provider: TaskProvider, fn: () => Promise<R>, done: (r: R) => string) {
    setBusy(provider);
    setMsg(null);
    try {
      const r = await fn();
      if (r.status) setStatus(r.status);
      setMsg({ provider, ok: r.ok, text: r.ok ? done(r) : r.message || "没有成功" });
      if (r.ok) await onChanged?.();
      return r.ok;
    } finally {
      setBusy(null);
      setWaiting(null);
    }
  }

  const startGoogle = () => setTaskSyncEnabled("google_tasks", true).then((e) => (e.ok ? syncTasksNow("google_tasks") : e));

  async function authorize(provider: "feishu" | "google_tasks") {
    // 在点击里先开窗口，不然浏览器会拦
    const win = openBlankPopup();
    const label = TASK_PROVIDER_LABEL[provider];
    await act(
      provider,
      async () => {
        const r = provider === "feishu" ? await connectFeishu() : await startGoogleConnect(["tasks"]);
        const url = r.ok && r.url ? safeExternalUrl(r.url, OAUTH_HOSTS) : null;
        if (!url) {
          win?.close();
          return { ok: false, message: r.message || "授权地址异常，已阻止跳转" };
        }
        if (win) win.location.href = url;
        else window.location.href = url;
        setMsg({ provider, ok: true, text: `在打开的页面上同意授权，这里会自动更新…` });
        setWaiting(provider);
        const waiter = stoppableWait();
        stopWaiting.current = waiter.stop;
        for (const until = Date.now() + WAIT_MS; Date.now() < until; ) {
          if (await waiter.wait(2_000)) {
            win?.close();
            return { ok: false, message: "已停下，没有连接。要连接再点一次。" };
          }
          const s = await fetchTaskSync();
          if (!s.status?.providers.find((p) => p.provider === provider)?.connected) continue;
          return provider === "google_tasks" ? startGoogle() : s;
        }
        return { ok: false, message: `还没收到${label}的授权，可以重新点一次。` };
      },
      () => `已连接${label}，待办会出现在待办清单里。`,
    );
  }

  const disconnect = (p: TaskProviderStatus) => {
    const label = TASK_PROVIDER_LABEL[p.provider];
    if (!window.confirm(`断开${label}？\n断开后不再同步，${label}里的待办不受影响。`)) return;
    const remove = p.openTasks > 0 && window.confirm(`从${label}拉来的待办也从看板移走吗？\n「确定」移走（包括已完成的）；「取消」留在看板。`);
    void act(p.provider, () => disconnectTasks(p.provider, remove), (r) => `已断开${r.removed ? `，移走了 ${r.removed} 条` : ""}。`);
  };

  const local = onThisComputer();
  const needLocal = local ? null : <p className="form-msg form-msg-warn">请在运行看板的电脑上用 http://127.0.0.1 打开看板再连接，授权只会跳回那台电脑。</p>;

  const setup: Record<TaskProvider, (p: TaskProviderStatus) => ReactNode> = {
    feishu: (p) => (
      <>
        <details open={!p.configured}>
          <summary>{p.configured ? "应用凭据已填写，点开可以更换" : "第一次要在飞书建一个应用（只做一次）"}</summary>
          <ol className="gcal-steps">
            <li>
              打开 <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">飞书开放平台 ↗</a>，创建「企业自建应用」。
            </li>
            <li>「权限管理」开通 <code>task:task:write</code> 和 <code>offline_access</code>。</li>
            <li>
              「安全设置 → 重定向 URL」加上 <code className="access-url">{status.feishuRedirectUri}</code>
            </li>
            <li>「版本管理与发布」里创建版本并发布。</li>
            <li>把「凭证与基础信息」里的 App ID 和 App Secret 填到下面。</li>
          </ol>
          <form
            className="tsync-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act("feishu", () => saveFeishuApp(appId, secret), () => "已保存，下一步点「连接飞书」。").then((ok) => ok && (setAppId(""), setSecret("")));
            }}
          >
            <label className="gcal-field">
              App ID
              <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="cli_…" autoComplete="off" spellCheck={false} />
            </label>
            <label className="gcal-field">
              App Secret
              <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" spellCheck={false} />
            </label>
            <button type="submit" className="btn-secondary btn-sm" disabled={busy !== null || !appId.trim() || !secret.trim()}>
              保存
            </button>
          </form>
        </details>
        {p.configured ? (
          <>
            {needLocal}
            <button type="button" className="btn-primary btn-sm" disabled={busy !== null || !local} onClick={() => void authorize("feishu")}>
              {p.expired ? "重新连接飞书" : "连接飞书"}
            </button>
          </>
        ) : null}
      </>
    ),
    notion: () => (
      <>
        <ol className="gcal-steps">
          <li>
            打开 <a href="https://www.notion.so/profile/integrations" target="_blank" rel="noreferrer">Notion 集成页 ↗</a>，新建一个内部集成，允许读取和更新内容，复制令牌。
          </li>
          <li>打开放待办的数据库，右上角 ⋯ →「连接」，加上这个集成。</li>
          <li>复制数据库页面的链接。数据库里要有「状态」或「勾选框」一栏；有日期栏时当作截止。</li>
        </ol>
        <form
          className="tsync-form"
          onSubmit={(e) => {
            e.preventDefault();
            void act("notion", () => saveNotion(token, database), (r) => `已连接：用「${r.fields?.done}」判断完成，${r.fields?.due ? `用「${r.fields.due}」当截止` : "没有日期栏，截止只留在看板"}。`).then(
              (ok) => ok && (setToken(""), setDatabase("")),
            );
          }}
        >
          <label className="gcal-field">
            令牌
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className="gcal-field">
            数据库链接
            <input value={database} onChange={(e) => setDatabase(e.target.value)} placeholder="https://www.notion.so/…" autoComplete="off" spellCheck={false} />
          </label>
          <button type="submit" className="btn-primary btn-sm" disabled={busy !== null || !token.trim() || !database.trim()}>
            连接 Notion
          </button>
        </form>
      </>
    ),
    google_tasks: (p) =>
      p.connected ? (
        <>
          <p className="field-hint">这个 Google 账号已经同意过待办权限，不用再授权。</p>
          <button type="button" className="btn-primary btn-sm" disabled={busy !== null} onClick={() => void act("google_tasks", startGoogle, () => "已打开，待办会出现在待办清单里。")}>
            开始同步
          </button>
        </>
      ) : p.configured ? (
        <>
          <p className="field-hint">和 Google 日历用同一个 Google 应用。先在 Google Cloud 控制台「API 和服务 → 库」启用 Google Tasks API，再点下面，多同意一项待办权限。</p>
          {needLocal}
          <button type="button" className="btn-primary btn-sm" disabled={busy !== null || !local} onClick={() => void authorize("google_tasks")}>
            连接 Google Tasks
          </button>
        </>
      ) : (
        <p className="field-hint">先到「日历」页点「Google 日历」，填好 Google 应用的凭据，再回来连接。</p>
      ),
  };

  return (
    <div className="tsync">
      <p>没完成的待办会拉进看板的「工作」待办。在看板或那边勾完成、改截止，两边会同步；看板里自己建的待办不往外发。</p>
      {status.providers.map((p) => {
        const label = TASK_PROVIDER_LABEL[p.provider];
        // Google 账号和日历共用：连上了账号、还没打开待办同步的，不算连接；暂停的（同步过）照样显示
        const on = p.connected && (p.enabled || p.provider !== "google_tasks" || p.lastSyncAt !== null);
        return (
          <section key={p.provider} className="tsync-item" aria-label={label}>
            <h4>
              {label}
              <span className="provider-badge" data-tone={on && p.enabled && !p.lastError ? "ok" : undefined}>
                {p.expired ? "授权已过期" : !on ? "未连接" : !p.enabled ? "已暂停" : p.syncing ? "正在同步" : p.lastError ? "同步出错" : "已连接"}
              </span>
            </h4>
            {on ? (
              <>
                <p className="field-hint">
                  {[p.detail, `看板上没完成的 ${p.openTasks} 条`, p.lastSyncAt ? `上次同步 ${formatRelativeZh(p.lastSyncAt)}` : "还没同步过"].filter(Boolean).join(" · ")}
                </p>
                {p.lastError ? <p className="form-msg form-msg-warn">{p.lastError}</p> : null}
                <div className="provider-actions">
                  <button type="button" className="btn-secondary btn-sm" disabled={busy !== null} onClick={() => void act(p.provider, () => syncTasksNow(p.provider), syncSummary)}>
                    {busy === p.provider ? "请稍等…" : "立即同步"}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy !== null}
                    onClick={() => void act(p.provider, () => setTaskSyncEnabled(p.provider, !p.enabled), () => (p.enabled ? "已暂停自动同步。" : "已恢复自动同步。"))}
                  >
                    {p.enabled ? "暂停" : "恢复"}
                  </button>
                  <button type="button" className="btn-ghost btn-sm" disabled={busy !== null} onClick={() => disconnect(p)}>
                    断开
                  </button>
                </div>
              </>
            ) : (
              setup[p.provider](p)
            )}
            {msg?.provider === p.provider ? (
              <p className={`form-msg ${msg.ok ? "form-msg-ok" : "form-msg-error"}`} role="status">
                {msg.text}{" "}
                {waiting === p.provider ? (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => stopWaiting.current()}>
                    不等了
                  </button>
                ) : null}
              </p>
            ) : null}
          </section>
        );
      })}
      <p className="field-hint">密钥和授权加密存在这台电脑的数据文件夹里，保存后不再显示，也不进备份。</p>
    </div>
  );
}
