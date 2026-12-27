import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CAL_KINDS, type CalKind } from "../lib/calendarItems.ts";
import { popLeft } from "../lib/popLeft.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { stoppableWait } from "../lib/stoppableWait.ts";
import { openBlankPopup, safeExternalUrl } from "../lib/safeUrl.ts";
import {
  disconnectGoogle,
  fetchGoogleStatus,
  googleSyncSummary,
  saveGoogleCalendar,
  saveGoogleClient,
  startGoogleConnect,
  syncGoogleCalendar,
  type GoogleStatus,
} from "../lib/googleApi.ts";

const POLL_MS = 60_000;
const CONNECT_POLL_MS = 2_000;
const CONNECT_WAIT_MS = 5 * 60_000;
/** 和 index.css 里 .gcal-pop 的宽度一样 */
const POP_WIDTH = 400;
const GOOGLE_OAUTH_HOSTS = ["accounts.google.com"] as const;

/**
 * 日历页「Google 日历」按钮 + 状态 + 设置面板（v2.7.0，按 Stitch 设计稿）。
 * 四种情况：没填应用凭据 → 填写说明；没连接 → 连接按钮；已连接 → 同步设置；
 * 授权过期 → 红色提示 + 重新连接。
 */
export function GoogleCalendarSync({ apiOnline }: { apiOnline: boolean }) {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [msg, setMsgState] = useState({ text: "", bad: false });
  const setMsg = (text: string, bad = false) => setMsgState({ text, bad });
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [draft, setDraft] = useState<GoogleStatus["calendar"] | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [, setTick] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const stopWaiting = useRef<() => void>(() => {});

  const refresh = useCallback(async () => {
    const s = await fetchGoogleStatus().catch(() => null);
    if (s) setStatus(s);
    return s;
  }, []);

  useEffect(() => {
    if (!apiOnline) return;
    const load = () =>
      fetchGoogleStatus()
        .then((s) => {
          if (s) setStatus(s);
          setTick((n) => n + 1);
        })
        .catch(() => undefined);
    void load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [apiOnline]);

  // Close on Escape / a click outside.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  // 每次画完都重算：连上、断开后按钮旁的字会变，工具栏一换行按钮就挪了位置
  const place = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const vw = document.documentElement.clientWidth;
    setLeft(popLeft(box.getBoundingClientRect(), Math.min(POP_WIDTH, vw - 32), { left: box.closest("main")?.getBoundingClientRect().left ?? 0, right: vw }));
  }, []);
  useLayoutEffect(() => {
    if (open) place();
  });
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place]);

  if (!apiOnline || !status) return null;

  const cal = draft ?? status.calendar;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(status.calendar);
  const onLoopback = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(window.location.hostname);

  function toggle() {
    setOpen((o) => !o);
    setDraft(null);
    setMsg("");
  }

  async function connect() {
    // Open the window inside the click, or the browser blocks it as a pop-up.
    const win = openBlankPopup();
    setBusy(true);
    setMsg("");
    try {
      const r = await startGoogleConnect();
      const safeUrl = r.ok && r.url ? safeExternalUrl(r.url, GOOGLE_OAUTH_HOSTS) : null;
      if (!safeUrl) {
        win?.close();
        setMsg(r.ok && r.url ? "授权地址异常，已阻止跳转" : r.message || "没能开始连接", true);
        return;
      }
      if (win) win.location.href = safeUrl;
      else window.location.href = safeUrl;
      setWaiting(true);
      const waiter = stoppableWait();
      stopWaiting.current = waiter.stop;
      const until = Date.now() + CONNECT_WAIT_MS;
      while (Date.now() < until) {
        if (await waiter.wait(CONNECT_POLL_MS)) {
          win?.close();
          setMsg("已停下，没有连接。要连接再点一次。");
          return;
        }
        const s = await refresh();
        if (s?.connected && !s.expired) {
          setMsg(`已连接 ${s.email || "Google 账号"}，正在第一次同步…`);
          return;
        }
      }
      setMsg("还没收到 Google 的授权。在打开的页面上完成后，这里会自动更新；也可以关掉重试。");
    } finally {
      setBusy(false);
      setWaiting(false);
    }
  }

  async function saveClient() {
    setBusy(true);
    setMsg("");
    try {
      const r = await saveGoogleClient(clientId.trim(), clientSecret.trim());
      if (r.ok && r.google) {
        setStatus(r.google);
        setClientId("");
        setClientSecret("");
        setMsg("已保存，下一步连接 Google 账号。");
      } else setMsg(r.message || "保存失败", true);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await saveGoogleCalendar(draft);
      if (r.ok && r.google) {
        setStatus(r.google);
        setDraft(null);
        setMsg("已保存，正在按新设置同步…");
        setTimeout(() => void refresh(), 3000);
      } else setMsg(r.message || "保存失败", true);
    } finally {
      setBusy(false);
    }
  }

  async function syncNow() {
    setBusy(true);
    setMsg("正在同步…");
    try {
      const r = await syncGoogleCalendar();
      if (r.google) setStatus(r.google);
      setMsg(googleSyncSummary(r), !r.ok);
    } finally {
      setBusy(false);
    }
  }

  async function doDisconnect() {
    if (!window.confirm("断开后不再同步。已经写进 Google 日历的日程会留在那里（可以在 Google 日历里删掉「物流进度」日历）。确定断开？")) return;
    setBusy(true);
    try {
      const r = await disconnectGoogle();
      if (r.google) setStatus(r.google);
      setMsg(r.ok ? "已断开 Google 账号。" : `没有断开：${r.message || "稍后再试"}`, !r.ok);
    } finally {
      setBusy(false);
    }
  }

  const setKind = (k: CalKind, on: boolean) =>
    setDraft({ ...cal, kinds: CAL_KINDS.map((x) => x.kind).filter((x) => (x === k ? on : cal.kinds.includes(x))) });

  let state: { tone: "ok" | "bad" | "warn" | "idle"; text: string } | null = null;
  if (status.connected && status.expired) state = { tone: "bad", text: "同步已暂停" };
  else if (status.connected && status.syncing) state = { tone: "idle", text: "正在同步…" };
  else if (status.connected && status.lastError) state = { tone: "warn", text: "同步出错" };
  else if (status.connected && status.lastSyncAt) state = { tone: "ok", text: `已同步 · ${formatRelativeZh(status.lastSyncAt)}` };
  else if (status.connected) state = { tone: "idle", text: "等待第一次同步" };

  return (
    <div className="gcal" ref={boxRef}>
      <button
        type="button"
        className="gcal-btn"
        data-tone={state?.tone === "bad" ? "bad" : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <span aria-hidden="true">⟳</span> Google 日历
      </button>
      {state ? (
        <span className="gcal-state" data-tone={state.tone} title={status.lastError || undefined}>
          {state.text}
        </span>
      ) : null}

      {open ? (
        <div className="gcal-pop" style={{ left }} role="dialog" aria-label="同步到 Google 日历">
          {status.connected && status.expired ? (
            <div className="gcal-alert" role="alert">
              <span>⚠ 授权已过期，同步已暂停</span>
              <button type="button" className="gcal-danger" disabled={(busy && !waiting) || !onLoopback} onClick={() => (waiting ? stopWaiting.current() : void connect())}>
                {waiting ? "不等了" : "重新连接"}
              </button>
            </div>
          ) : null}
          <div className="gcal-head">
            <h3>同步到 Google 日历</h3>
            <button type="button" className="gcal-x" aria-label="关闭" onClick={() => setOpen(false)}>
              ×
            </button>
          </div>

          {!status.configured ? (
            <div className="gcal-body">
              <p className="gcal-hint">
                先在 Google 那边建一个「应用」，看板才能代你写日历（只需要做一次）：
              </p>
              <ol className="gcal-steps">
                <li>
                  打开 <a href="https://console.cloud.google.com/" target="_blank" rel="noreferrer">Google Cloud 控制台 ↗</a>，新建一个项目。
                </li>
                <li>「API 和服务 → 库」里搜索 Google Calendar API，点「启用」。</li>
                <li>
                  「OAuth 同意屏幕」：用户类型选「外部」，填应用名称和你的邮箱；建好后点「发布应用」改成正式版（测试版的授权 7 天就会过期）。
                </li>
                <li>「凭据 → 创建凭据 → OAuth 客户端 ID」，应用类型选「桌面应用」。</li>
                <li>把弹出的客户端 ID 和客户端密钥填到下面。</li>
              </ol>
              <label className="gcal-field">
                客户端 ID
                <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="….apps.googleusercontent.com" autoComplete="off" spellCheck={false} />
              </label>
              <label className="gcal-field">
                客户端密钥
                <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" spellCheck={false} />
              </label>
              <p className="gcal-hint">只保存在这台电脑的数据文件夹里，不会显示出来。</p>
              <div className="gcal-foot">
                <span />
                <button type="button" className="btn-primary btn-sm" disabled={busy || !clientId.trim() || !clientSecret.trim()} onClick={() => void saveClient()}>
                  保存
                </button>
              </div>
            </div>
          ) : !status.connected ? (
            <div className="gcal-body">
              <p className="gcal-hint">连接后可把预计送达、需跟进和待办同步到 Google 日历，手机上也能看到。</p>
              {!onLoopback ? (
                <p className="gcal-warn">请在运行看板的那台电脑上，用 http://127.0.0.1 打开看板再连接（Google 只会跳回本机地址）。</p>
              ) : null}
              <div className="gcal-foot">
                <span className="gcal-hint">
                  {status.clientSource === "env" ? "应用凭据由 .env 设定" : "应用凭据已填写"}
                </span>
                {waiting ? (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => stopWaiting.current()}>
                    不等了
                  </button>
                ) : null}
                <button type="button" className="btn-primary btn-sm" disabled={busy || !onLoopback} onClick={() => void connect()}>
                  {waiting ? "等待 Google 授权…" : "连接 Google 账号"}
                </button>
              </div>
            </div>
          ) : (
            <div className="gcal-body">
              <div className="gcal-account">
                <span className="tabular-nums">{status.email || "Google 账号"}</span>
                {status.expired ? <span className="gcal-bad">授权已过期</span> : null}
                <button type="button" className="gcal-link-bad" disabled={busy} onClick={() => void doDisconnect()}>
                  断开
                </button>
              </div>

              <fieldset className="gcal-group">
                <legend>同步方向</legend>
                <label>
                  <input type="radio" name="gcal-dir" checked={cal.direction === "push"} onChange={() => setDraft({ ...cal, direction: "push" })} />
                  仅推送到 Google 日历
                </label>
                <label>
                  <input type="radio" name="gcal-dir" checked={cal.direction === "two_way"} onChange={() => setDraft({ ...cal, direction: "two_way" })} />
                  双向同步
                </label>
                {cal.direction === "two_way" ? (
                  <p className="gcal-hint">在 Google 日历里改待办的时间，会改回看板的截止时间；删掉的待办日程不再重建。其他事项以看板为准。</p>
                ) : null}
              </fieldset>

              <fieldset className="gcal-group gcal-kinds">
                <legend>同步哪些事项</legend>
                {CAL_KINDS.map((k) => (
                  <label key={k.kind} data-kind={k.kind}>
                    <input type="checkbox" checked={cal.kinds.includes(k.kind)} onChange={(e) => setKind(k.kind, e.target.checked)} />
                    <span className="cal-dot" aria-hidden="true" />
                    {k.label}
                  </label>
                ))}
              </fieldset>

              <div className="gcal-group">
                <span className="gcal-legend">写入的日历</span>
                <div className="gcal-calname">{status.calendarName}</div>
                <p className="gcal-hint">
                  {status.calendarCreated ? "Google 日历里的「物流进度」日历，看板只写这一个日历。" : "将在 Google 日历中新建此日历，看板只写这一个日历。"}
                </p>
              </div>

              <div className="gcal-foot">
                <span className="gcal-hint">预计送达日期更新时，Google 日历中的日程会同步改期。</span>
                <div className="gcal-actions">
                  <button type="button" className="btn-ghost btn-sm" disabled={busy || status.expired} onClick={() => void syncNow()}>
                    立即同步
                  </button>
                  <button type="button" className="btn-primary btn-sm" disabled={busy || !dirty} onClick={() => void save()}>
                    保存
                  </button>
                </div>
              </div>
              {status.lastError && !status.expired ? <p className="gcal-warn">上次同步：{status.lastError}</p> : null}
            </div>
          )}
          {msg.text ? (
            <p className="gcal-msg" data-tone={msg.bad ? "bad" : undefined} role={msg.bad ? "alert" : "status"}>
              {msg.text}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
