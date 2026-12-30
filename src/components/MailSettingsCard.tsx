import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { keepModal } from "../lib/pageHidden.ts";
import { MAIL_PROVIDERS, providerForAddress, type MailProvider } from "../../shared/mailProviders.ts";
import { MAIL_GROUPS, mailProvider, takesPassword } from "../../shared/domain/mailSources.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { fetchMailState, mailShortTime, mailStateKey, type MailboxStateView } from "../lib/mailApi.ts";
import { MAIL_LIST_KEY } from "../lib/mailInboxApi.ts";
import {
  clearMailAuth,
  fetchMailSettings,
  mailSettingsKey,
  removeMailbox,
  saveMailSettings,
  setMailboxEnabled,
  testMailSettings,
  type MailForm,
  type MailSettingsView,
  type SavedMailbox,
} from "../lib/mailSettingsApi.ts";

type Result = { tone: "ok" | "error"; text: string } | null;
type Badge = { tone: "" | "ok" | "warn" | "error"; text: string };

/**
 * 设置 →「数据接入 · 自动读邮箱」：接一个或好几个邮箱（v3.4.0），各自能改、停用、删除。
 * 授权码加密存在这台电脑的看板里，页面只显示「已加密保存」，不会再显示出来。
 * 「测试连接」只登录试一下；「保存」也会先登录，成功才存。
 */
export function MailSettingsCard({ onChanged }: { onChanged?: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: mailSettingsKey, queryFn: fetchMailSettings });
  const state = useQuery({ queryKey: mailStateKey, queryFn: fetchMailState });
  const [result, setResult] = useState<Result>(null);
  /** 正在改哪一个；"new" = 正在加 */
  const [editing, setEditing] = useState<string | null>(null);
  const [busyId, setBusyId] = useState("");
  const msgRef = useRef<HTMLParagraphElement>(null);
  // 保存后表单收起，页面会变短：把结果带回眼前
  const scrolledFor = useRef<typeof result>(null);
  useEffect(() => {
    // 从别的页面回来时（v3.4.0 页面留在后台）不再滚一次
    if (!result || scrolledFor.current === result) return;
    scrolledFor.current = result;
    msgRef.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  if (q.isError) return <p className="field-hint">读不出邮箱设置：{(q.error as Error).message}</p>;
  if (!q.data) return <p className="field-hint">正在读邮箱设置…</p>;
  const view = q.data;
  const list = view.mailboxes;
  const adding = editing === "new" || !list.length;

  const refresh = async (next: MailSettingsView) => {
    qc.setQueryData(mailSettingsKey, next);
    await qc.invalidateQueries({ queryKey: mailSettingsKey });
    await qc.invalidateQueries({ queryKey: mailStateKey });
    // 停用、新接、换了地址的，「没拉过的日子」跟着变
    void qc.invalidateQueries({ queryKey: MAIL_LIST_KEY });
    onChanged?.();
  };

  async function act(m: SavedMailbox, run: () => Promise<MailSettingsView>) {
    setBusyId(m.id);
    setResult(null);
    try {
      const next = await run();
      setResult({ tone: "ok", text: next.message || "已保存。" });
      await refresh(next);
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusyId("");
    }
  }

  const remove = (m: SavedMailbox) => {
    if (!window.confirm(`删除邮箱 ${m.label}？\n\n只删这里的设置和授权码，已经读进来的邮件和订单都留着。`)) return;
    if (editing === m.id) setEditing(null);
    void act(m, () => removeMailbox(m.id));
  };

  const changed = async (next: MailSettingsView) => {
    setResult({ tone: "ok", text: next.message || "已保存。" });
    await refresh(next);
  };
  const done = async (next: MailSettingsView) => {
    setEditing(null);
    await changed(next);
  };

  const on = list.filter((m) => m.enabled).length;
  return (
    <div className="mail-set">
      <div className="mail-set-head">
        <b>邮件接入</b>
        <span className="mail-set-count">
          {list.length ? `${list.length} 个邮箱${on < list.length ? ` · ${list.length - on} 个停用` : ""}` : view.source === "env" ? "用 .env 的设置" : "未设置"}
        </span>
      </div>
      {view.source === "env" ? (
        <p className="field-hint">
          现在读的是 .env 里的邮箱（{view.env.userMasked || "已设置"}）。在这里加了邮箱后，只读这里的；要接着读原来那个，把它也加进来。
        </p>
      ) : null}

      {result ? (
        <p ref={msgRef} className="mail-set-msg" data-tone={result.tone} role="status">
          {result.text}
        </p>
      ) : null}

      {list.length ? (
        <ul className="mail-set-list" aria-label="已接的邮箱">
          {list.map((m) => {
            const live = state.data?.mailboxes.find((x) => x.id === m.id);
            const badge = badgeOf(m, live);
            const open = editing === m.id;
            return (
              <li key={m.id} data-off={m.enabled ? undefined : "true"}>
                <div className="mail-set-row">
                  <span className="mail-set-who">
                    <b>{m.label}</b>
                    <small>
                      {mailProvider(m.provider)?.name ?? "其他邮箱"}
                      {live?.lastAt ? ` · ${live.error ? "上次试" : "上次读"} ${mailShortTime(live.lastAt)}` : ""}
                    </small>
                  </span>
                  <span className="mail-set-badge" data-tone={badge.tone || undefined}>
                    <span aria-hidden="true" />
                    {badge.text}
                  </span>
                  <span className="mail-set-row-actions">
                    <button type="button" className="mail-set-link" aria-expanded={open} disabled={Boolean(busyId)} onClick={() => (setEditing(open ? null : m.id), setResult(null))}>
                      {open ? "收起" : "修改"}
                    </button>
                    <button type="button" className="mail-set-link" disabled={Boolean(busyId)} onClick={() => void act(m, () => setMailboxEnabled(m.id, !m.enabled))}>
                      {m.enabled ? "停用" : "启用"}
                    </button>
                    <button type="button" className="mail-set-danger" disabled={Boolean(busyId)} onClick={() => remove(m)}>
                      删除
                    </button>
                  </span>
                </div>
                {live?.error && m.enabled ? (
                  <p className="mail-set-msg" data-tone="error">
                    {live.error}
                    {live.paused ? mailProvider(m.provider)?.supported === false ? " 自动拉取已暂停。" : " 自动拉取已暂停，换好授权码保存后恢复。" : ""}
                  </p>
                ) : null}
                {open ? <MailSettingsForm key={m.savedAt} saved={m} failing={Boolean(live?.error)} onSaved={done} onChanged={changed} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {adding ? (
        <MailSettingsForm key="new" saved={null} onSaved={done} onChanged={changed} onCancel={list.length ? () => setEditing(null) : undefined} />
      ) : (
        <div className="mail-set-add">
          <button type="button" className="btn-secondary btn-sm" disabled={list.length >= view.max} onClick={() => (setEditing("new"), setResult(null))}>
            添加邮箱
          </button>
          <span className="field-hint">
            {list.length >= view.max ? `最多接 ${view.max} 个，先删掉不用的。` : "几个邮箱一个接一个读；同一封信、同一个订单从两个邮箱进来只记一次。"}
          </span>
        </div>
      )}
    </div>
  );
}

function badgeOf(m: SavedMailbox, live: MailboxStateView | undefined): Badge {
  if (!m.enabled) return { tone: "", text: "已停用" };
  if (m.unreadable) return { tone: "warn", text: "授权码要重新填" };
  if (!m.hasAuthCode) return { tone: "warn", text: "没填授权码" };
  if (live?.state === "auth_failed") return { tone: "error", text: "登录失败" };
  if (live?.state === "failed") return { tone: "error", text: live.errorKind === "network" ? "连不上" : "拉取失败" };
  // 跳过登录测试存的、也还没读过信：不说「已连接」
  if (live?.state !== "ok" && !m.verifiedAt) return { tone: "", text: "没测试过" };
  return { tone: "ok", text: "已连接" };
}

/** 还没选服务商 */
const NOT_CHOSEN: MailProvider = { id: "", name: "", host: "", port: 993, domains: [], steps: [], url: "", urlLabel: "", official: null, supported: true };

function initialForm(m: SavedMailbox | null): MailForm {
  // 存着的服务商不认识了：当「其他邮箱」，服务器地址照旧
  const p = m ? (mailProvider(m.provider) ?? mailProvider("custom")!) : NOT_CHOSEN;
  return { id: m?.id, provider: p.id, user: m?.user || "", host: m?.host || p.host, port: m?.port || p.port, authCode: "" };
}

function MailSettingsForm({
  saved,
  failing = false,
  onSaved,
  onChanged,
  onCancel,
}: {
  /** null = 新加一个 */
  saved: SavedMailbox | null;
  /** 最近一次没读成：不再写「上次登录成功」 */
  failing?: boolean;
  onSaved: (next: MailSettingsView) => Promise<void>;
  onChanged: (next: MailSettingsView) => Promise<void>;
  onCancel?: () => void;
}) {
  const ids = useId();
  const [form, setForm] = useState<MailForm>(() => initialForm(saved));
  // 自己选过服务商，就不再跟着地址后缀变
  const [picked, setPicked] = useState(Boolean(saved));
  const [replacing, setReplacing] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState<"" | "test" | "save" | "clear">("");
  const [result, setResult] = useState<Result>(null);
  const howto = useRef<HTMLDialogElement>(null);
  const [guide, setGuide] = useState(form.provider);

  const preset = mailProvider(form.provider) ?? NOT_CHOSEN;
  const custom = preset.id === "custom";
  // 接不了的只拦新加的；以前存过的照常能改、能试
  const blocked = !preset.supported && saved?.provider !== preset.id;
  const codeLabel = takesPassword(preset.id) ? "授权码或密码" : "授权码";
  const sameUser = Boolean(saved && saved.user.toLowerCase() === form.user.trim().toLowerCase());
  // 存过授权码、邮箱地址没改、也没点「更换」：不用再填
  const codeKept = Boolean(saved?.hasAuthCode && !saved.unreadable && sameUser && !replacing);
  const code = form.authCode?.trim() || "";
  const canSubmit = Boolean(form.provider && form.user.trim() && (codeKept || code) && (!custom || form.host.trim()));
  const domain = form.user.trim().toLowerCase().split("@")[1] ?? "";
  // 个人邮箱选错了服务商（公司域名常见）：先说一声，免得白试
  const mismatch = domain.includes(".") && preset.domains.length > 0 && !preset.domains.includes(domain);

  const set = (patch: Partial<MailForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setResult(null);
  };
  const withProvider = (p: MailProvider): Partial<MailForm> => ({
    provider: p.id,
    host: p.id === "custom" ? (custom ? form.host : "") : p.host,
    port: p.id === "custom" && custom ? form.port : p.port,
  });
  const typeUser = (user: string) => {
    // 认不出（公司域名、还没填完）就空着让人选，不猜一家
    set({ user, ...(picked ? {} : withProvider(providerForAddress(user) ?? NOT_CHOSEN)) });
  };

  const payload = (): MailForm => ({ ...form, user: form.user.trim(), authCode: codeKept ? undefined : code });

  async function test() {
    setBusy("test");
    setResult(null);
    const r = await testMailSettings(payload()).catch((e: Error) => ({ ok: false, message: e.message }));
    setBusy("");
    setResult({ tone: r.ok ? "ok" : "error", text: r.ok ? `连接成功 · ${r.message}` : r.message });
  }

  async function save() {
    setBusy("save");
    setResult(null);
    try {
      await onSaved(await saveMailSettings(payload()));
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function clearCode() {
    if (!saved || !window.confirm(`清除 ${saved.label} 的授权码？\n\n清除后不再自动读这个邮箱，直到重新填写。`)) return;
    setBusy("clear");
    try {
      await onChanged(await clearMailAuth(saved.id));
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="mail-set-form" data-framed={saved || onCancel ? "true" : undefined}>
      {!saved && onCancel ? <b>添加一个邮箱</b> : null}
      {saved?.unreadable ? (
        <p className="mail-set-msg" data-tone="error">保存的授权码在这台电脑上解不开（可能换了电脑或数据文件夹），请重新填写。</p>
      ) : null}
      <div className="mail-set-grid">
        <label>
          <span>邮箱地址</span>
          <input type="email" autoComplete="off" placeholder="name@qq.com" value={form.user} onChange={(e) => typeUser(e.target.value)} />
        </label>
        <label>
          <span>邮箱服务商</span>
          <select
            value={form.provider}
            onChange={(e) => {
              setPicked(true);
              set(withProvider(mailProvider(e.target.value)!));
            }}
          >
            {form.provider ? null : <option value="">填好地址自动选，或自己选</option>}
            {MAIL_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.supported ? "" : "（不能直接接）"}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {blocked ? null : (
          <>
            <label className="mail-set-host">
              <span>IMAP 服务器</span>
              <input value={form.host} readOnly={!custom} placeholder="imap.example.com" onChange={(e) => set({ host: e.target.value })} />
            </label>
            <label className="mail-set-port">
              <span>端口（SSL 加密）</span>
              <input inputMode="numeric" value={form.port} readOnly={!custom} onChange={(e) => set({ port: e.target.value.replace(/\D/g, "") })} />
            </label>
          </>
        )}
      </div>

      {blocked ? (
        <Unsupported provider={preset} />
      ) : (
        <>
          {!form.provider && /\.[a-z]{2,}$/.test(domain) ? (
            <p className="field-hint">认不出 @{domain} 是哪家的邮箱。公司邮箱请选对应的企业邮箱；列表里没有的选「其他邮箱」，自己填服务器。</p>
          ) : null}
          {mismatch ? (
            <p className="field-hint">
              @{domain} 不是{preset.name}的地址。公司邮箱请选对应的企业邮箱；列表里没有的选「其他邮箱」，自己填服务器。
            </p>
          ) : null}
          {preset.note ? <p className="mail-set-note">{preset.note}</p> : null}
          <label className="mail-set-code" htmlFor={`${ids}-code`}>
            <span>{codeLabel}</span>
          </label>
          {codeKept ? (
            <div className="mail-set-kept">
              <span aria-label="授权码已保存">••••••••••••</span>
              <span className="mail-set-lock">已加密保存</span>
              <button type="button" className="btn-ghost btn-sm" onClick={() => (setReplacing(true), setResult(null))}>
                更换
              </button>
            </div>
          ) : (
            <div className="mail-set-input">
              <input
                id={`${ids}-code`}
                type={showCode ? "text" : "password"}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={saved?.hasAuthCode && !sameUser ? "换了邮箱地址，请填这个邮箱的授权码" : takesPassword(preset.id) ? "粘贴授权码，或填邮箱密码" : "粘贴邮箱生成的授权码"}
                value={form.authCode || ""}
                onChange={(e) => set({ authCode: e.target.value })}
              />
              <button type="button" className="mail-set-eye" aria-label={showCode ? "隐藏授权码" : "显示授权码"} aria-pressed={showCode} onClick={() => setShowCode((v) => !v)}>
                {showCode ? "隐藏" : "显示"}
              </button>
              {replacing && saved?.hasAuthCode && sameUser ? (
                <button type="button" className="btn-ghost btn-sm" onClick={() => (setReplacing(false), set({ authCode: "" }))}>
                  不换了
                </button>
              ) : null}
            </div>
          )}
          <p className="field-hint">
            {!preset.supported ? "以前存的会照常试，多半登不上，建议改用重定向。" : takesPassword(preset.id) ? "这家有授权码就填授权码，没有就填邮箱密码。" : "多数邮箱要先在网页版开启 IMAP，再生成授权码，不是登录密码。"}填的内容会加密保存在这台电脑的看板里，页面上不会再显示。{" "}
            <button
              type="button"
              className="mail-set-link"
              onClick={() => {
                setGuide(form.provider || "qq");
                howto.current?.showModal();
              }}
            >
              {custom ? "怎么填" : !preset.id ? "怎么拿授权码" : !preset.supported ? "改用重定向怎么设" : `${preset.name} 怎么${takesPassword(preset.id) ? "接" : "拿授权码"}`}
            </button>
          </p>
        </>
      )}

      {result ? (
        <p className="mail-set-msg" data-tone={result.tone} role="status">
          {result.text}
        </p>
      ) : null}
      {saved?.verifiedAt && !failing && !result && !blocked ? <p className="field-hint">上次验证 {formatRelativeZh(saved.verifiedAt)} · 登录成功</p> : null}

      <div className="mail-set-actions">
        {saved?.hasAuthCode ? (
          <button type="button" className="mail-set-danger" disabled={Boolean(busy)} onClick={() => void clearCode()}>
            清除授权码
          </button>
        ) : null}
        <span className="mail-set-spacer" />
        {onCancel ? (
          <button type="button" className="btn-ghost btn-sm" disabled={Boolean(busy)} onClick={onCancel}>
            取消
          </button>
        ) : null}
        {blocked ? null : (
          <>
            <button type="button" className="btn-secondary btn-sm" disabled={!canSubmit || Boolean(busy)} onClick={() => void test()}>
              {busy === "test" ? "正在连接…" : "测试连接"}
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={!canSubmit || Boolean(busy)} onClick={() => void save()}>
              {busy === "save" ? "正在保存…" : "保存"}
            </button>
          </>
        )}
      </div>

      <HowToDialog dialogRef={howto} id={guide} setId={setGuide} />
    </div>
  );
}

/** 接不了的服务商（Outlook）：说明原因和重定向办法。 */
function Unsupported({ provider }: { provider: MailProvider }) {
  return (
    <div className="mail-set-unsupported" role="note">
      <p>{provider.note}</p>
      <ol>
        {provider.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p>
        <a href={provider.url} target="_blank" rel="noreferrer noopener">
          {provider.urlLabel} ↗
        </a>
        <a href={provider.official ?? provider.url} target="_blank" rel="noreferrer noopener">
          微软的说明 ↗
        </a>
      </p>
    </div>
  );
}

function HowToDialog({ dialogRef, id, setId }: { dialogRef: React.RefObject<HTMLDialogElement | null>; id: string; setId: (id: string) => void }) {
  const titleId = useId();
  const p = mailProvider(id) ?? MAIL_PROVIDERS[0]!;
  // 切到别的页时要真的关掉，不然窗口看不见、整个看板却点不动；回来再打开
  const wasOpen = useRef(false);
  useLayoutEffect(() => keepModal(dialogRef.current, wasOpen), [dialogRef]);
  return (
    <dialog ref={dialogRef} className="mail-howto" aria-labelledby={titleId} onClick={(e) => e.target === e.currentTarget && dialogRef.current?.close()}>
      <div className="mail-howto-body">
        <header>
          <h3 id={titleId}>{p.supported ? "怎么接这个邮箱" : `${p.name} 的邮件怎么进来`}</h3>
          <button type="button" className="mail-howto-x" aria-label="关闭" onClick={() => dialogRef.current?.close()}>
            ×
          </button>
        </header>
        <select className="mail-howto-pick" aria-label="邮箱服务商" value={p.id} onChange={(e) => setId(e.target.value)}>
          {MAIL_PROVIDERS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        {!p.supported ? (
          <Unsupported provider={p} />
        ) : (
          <>
            <ol>
              {p.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            {p.host ? (
              <p className="mail-howto-server">
                <span>服务器</span>
                <code>
                  {p.host} · 端口 {p.port} · SSL
                </code>
              </p>
            ) : null}
            {p.note ? <p className="mail-howto-warn">{p.note}</p> : null}
            <p className="mail-howto-warn">
              {takesPassword(p.id)
                ? "填的授权码或密码会加密保存在这台电脑的看板里；改了密码要回来更新。"
                : "授权码一般只显示一次，复制后直接粘贴到看板；如果泄露了，到邮箱设置里停用后重新生成。"}
            </p>
          </>
        )}
        <footer>
          <span className="mail-howto-links">
            {p.url && p.supported ? (
              <a className="btn-secondary btn-sm" href={p.url} target="_blank" rel="noreferrer noopener">
                {p.urlLabel} ↗
              </a>
            ) : null}
            {p.official && p.supported ? (
              <a href={p.official} target="_blank" rel="noreferrer noopener">
                官方说明 ↗
              </a>
            ) : null}
          </span>
          <button type="button" className="btn-primary btn-sm" onClick={() => dialogRef.current?.close()}>
            我知道了
          </button>
        </footer>
      </div>
    </dialog>
  );
}
