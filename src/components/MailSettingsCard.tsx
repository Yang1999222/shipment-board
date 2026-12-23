import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { keepModal } from "../lib/pageHidden.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { mailStateKey } from "../lib/mailApi.ts";
import {
  AUTH_GUIDES,
  clearMailAuth,
  fetchMailSettings,
  guideFor,
  mailSettingsKey,
  removeMailSettings,
  saveMailSettings,
  testMailSettings,
  type MailForm,
  type MailSettingsView,
} from "../lib/mailSettingsApi.ts";

type Result = { tone: "ok" | "error"; text: string } | null;

/**
 * v2.27.0 设置 →「数据接入 · 自动读邮箱」：在页面上填邮箱和授权码（Stitch「设置 · 邮件接入」）。
 * 授权码加密存在这台电脑的看板里，页面只显示「已加密保存」，不会再显示出来。
 * 「测试连接」只登录试一下；「保存」也会先登录，成功才存。
 */
export function MailSettingsCard({ onChanged }: { onChanged?: () => void }) {
  const q = useQuery({ queryKey: mailSettingsKey, queryFn: fetchMailSettings });
  // 保存 / 删除的结果放在外面：表单因为「有没有存过」换了一份时，提示还在
  const [result, setResult] = useState<Result>(null);
  if (q.isError) return <p className="field-hint">读不出邮箱设置：{(q.error as Error).message}</p>;
  if (!q.data) return <p className="field-hint">正在读邮箱设置…</p>;
  return (
    <MailSettingsForm key={q.data.mailbox ? "saved" : "none"} view={q.data} result={result} setResult={setResult} onChanged={onChanged} />
  );
}

function initialForm(view: MailSettingsView): MailForm {
  const m = view.mailbox;
  const p = view.presets.find((x) => x.id === (m?.provider || "qq")) ?? view.presets[0]!;
  return { provider: p.id, user: m?.user || "", host: m?.host || p.host, port: m?.port || p.port, authCode: "" };
}

function MailSettingsForm({
  view,
  result,
  setResult,
  onChanged,
}: {
  view: MailSettingsView;
  result: Result;
  setResult: (r: Result) => void;
  onChanged?: () => void;
}) {
  const ids = useId();
  const qc = useQueryClient();
  const [form, setForm] = useState<MailForm>(() => initialForm(view));
  const [guideTab, setGuideTab] = useState(() => guideFor(initialForm(view).provider).id);
  const [replacing, setReplacing] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState<"" | "test" | "save" | "clear" | "remove">("");
  const [testedOk, setTestedOk] = useState<string | null>(null);
  const howto = useRef<HTMLDialogElement>(null);

  const saved = view.mailbox;
  const preset = view.presets.find((p) => p.id === form.provider) ?? view.presets[0]!;
  const custom = preset.id === "custom";
  const sameUser = Boolean(saved && saved.user.toLowerCase() === form.user.trim().toLowerCase());
  // 存过授权码、邮箱地址没改、也没点「更换」：不用再填
  const codeKept = Boolean(saved?.hasAuthCode && !saved.unreadable && sameUser && !replacing);
  const code = form.authCode?.trim() || "";
  const canSubmit = Boolean(form.user.trim() && (codeKept || code) && (!custom || form.host.trim()));
  const fp = JSON.stringify({ ...form, authCode: code ? "set" : "" });

  const set = (patch: Partial<MailForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setResult(null);
    setTestedOk(null);
  };
  const pickProvider = (id: string) => {
    const p = view.presets.find((x) => x.id === id)!;
    set({ provider: id, host: id === "custom" ? (form.provider === "custom" ? form.host : "") : p.host, port: p.port });
  };

  const refresh = async (next?: MailSettingsView) => {
    if (next) qc.setQueryData(mailSettingsKey, next);
    await qc.invalidateQueries({ queryKey: mailSettingsKey });
    await qc.invalidateQueries({ queryKey: mailStateKey });
    onChanged?.();
  };

  const payload = (): MailForm => ({ ...form, authCode: codeKept ? undefined : code });

  async function test() {
    setBusy("test");
    setResult(null);
    const r = await testMailSettings(payload()).catch((e: Error) => ({ ok: false, message: e.message }));
    setBusy("");
    setResult({ tone: r.ok ? "ok" : "error", text: r.ok ? `连接成功 · ${r.message}` : r.message });
    setTestedOk(r.ok ? fp : null);
  }

  async function save() {
    setBusy("save");
    setResult(null);
    try {
      const next = await saveMailSettings(payload());
      setForm((f) => ({ ...f, authCode: "" }));
      setReplacing(false);
      setShowCode(false);
      setResult({ tone: "ok", text: next.message || "已保存。" });
      await refresh(next);
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function clearCode() {
    if (!window.confirm("清除保存的授权码？清除后自动读邮件会停下，直到重新填写。")) return;
    setBusy("clear");
    try {
      const next = await clearMailAuth();
      setResult({ tone: "ok", text: next.message || "授权码已清除。" });
      setReplacing(true);
      await refresh(next);
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function removeAll() {
    if (!window.confirm("删除页面上的邮箱设置？（.env 里的设置不受影响）")) return;
    setBusy("remove");
    try {
      const next = await removeMailSettings();
      setResult({ tone: "ok", text: next.message || "已删除。" });
      setReplacing(false);
      await refresh(next);
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  const badge: { tone: string; text: string } = saved?.unreadable
    ? { tone: "warn", text: "授权码要重新填" }
    : result?.tone === "error"
      ? { tone: "error", text: "验证失败" }
      : testedOk === fp
        ? { tone: "ok", text: "验证通过" }
        : saved?.hasAuthCode
          ? { tone: "ok", text: "已连接" }
          : view.source === "env"
            ? { tone: "ok", text: "用 .env 的设置" }
            : { tone: "", text: "未设置" };

  return (
    <div className="mail-set">
      <div className="mail-set-head">
        <b>邮件接入</b>
        <span className="mail-set-badge" data-tone={badge.tone || undefined}>
          <span aria-hidden="true" />
          {badge.text}
        </span>
      </div>
      {view.source === "env" && !saved ? (
        <p className="field-hint">现在用的是 .env 里的邮箱（{view.env.userMasked || "已设置"}）。在这里保存后，改用这里填的。</p>
      ) : null}
      {saved?.unreadable ? (
        <p className="mail-set-msg" data-tone="error">保存的授权码在这台电脑上解不开（可能换了电脑或数据文件夹），请重新填写。</p>
      ) : null}

      <div className="mail-set-grid">
        <label>
          <span>邮箱服务商</span>
          <select value={form.provider} onChange={(e) => pickProvider(e.target.value)}>
            {view.presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === "custom" ? "自定义 IMAP" : p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>邮箱地址</span>
          <input type="email" autoComplete="username" placeholder="name@qq.com" value={form.user} onChange={(e) => set({ user: e.target.value })} />
        </label>
        <label className="mail-set-host">
          <span>IMAP 服务器</span>
          <input value={form.host} readOnly={!custom} placeholder="imap.example.com" onChange={(e) => set({ host: e.target.value })} />
        </label>
        <label className="mail-set-port">
          <span>端口</span>
          <input inputMode="numeric" value={form.port} readOnly={!custom} onChange={(e) => set({ port: e.target.value.replace(/\D/g, "") })} />
        </label>
        <span className="mail-set-ssl">SSL 加密连接</span>
      </div>

      <label className="mail-set-code" htmlFor={`${ids}-code`}>
        <span>邮箱授权码</span>
      </label>
      {codeKept ? (
        <div className="mail-set-kept">
          <span aria-label="授权码已保存">••••••••••••</span>
          <span className="mail-set-lock">已加密保存</span>
          <button type="button" className="btn-ghost btn-sm" onClick={() => (setReplacing(true), setResult(null), setTestedOk(null))}>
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
            placeholder={saved?.hasAuthCode && !sameUser ? "换了邮箱地址，请填这个邮箱的授权码" : "粘贴邮箱生成的授权码"}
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
        授权码不是邮箱登录密码。要在邮箱网页版开启 IMAP 服务后生成，Gmail / Outlook 用「应用专用密码」。授权码加密保存在这台电脑的看板里，页面上不会再显示。{" "}
        <button type="button" className="mail-set-link" onClick={() => {
            setGuideTab(guideFor(form.provider).id);
            howto.current?.showModal();
          }}>
          如何获取授权码
        </button>
      </p>

      {result ? (
        <p className="mail-set-msg" data-tone={result.tone} role="status">
          {result.text}
        </p>
      ) : null}
      {saved?.verifiedAt && !result ? <p className="field-hint">上次验证 {formatRelativeZh(saved.verifiedAt)} · 连接正常</p> : null}

      <div className="mail-set-actions">
        {saved?.hasAuthCode ? (
          <button type="button" className="mail-set-danger" disabled={Boolean(busy)} onClick={() => void clearCode()}>
            清除授权码
          </button>
        ) : saved ? (
          <button type="button" className="mail-set-danger" disabled={Boolean(busy)} onClick={() => void removeAll()}>
            删除页面上的设置
          </button>
        ) : null}
        <span className="mail-set-spacer" />
        <button type="button" className="btn-secondary btn-sm" disabled={!canSubmit || Boolean(busy)} onClick={() => void test()}>
          {busy === "test" ? "正在连接…" : "测试连接"}
        </button>
        <button type="button" className="btn-primary btn-sm" disabled={!canSubmit || Boolean(busy)} onClick={() => void save()}>
          {busy === "save" ? "正在保存…" : "保存"}
        </button>
      </div>

      <HowToDialog dialogRef={howto} tab={guideTab} setTab={setGuideTab} />
    </div>
  );
}

function HowToDialog({
  dialogRef,
  tab,
  setTab,
}: {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  tab: string;
  setTab: (id: string) => void;
}) {
  const titleId = useId();
  // 切到别的页时要真的关掉，不然窗口看不见、整个看板却点不动；回来再打开
  const wasOpen = useRef(false);
  useLayoutEffect(() => keepModal(dialogRef.current, wasOpen), [dialogRef]);
  const g = AUTH_GUIDES.find((x) => x.id === tab) ?? AUTH_GUIDES[0]!;
  return (
    <dialog ref={dialogRef} className="mail-howto" aria-labelledby={titleId} onClick={(e) => e.target === e.currentTarget && dialogRef.current?.close()}>
      <div className="mail-howto-body">
        <header>
          <h3 id={titleId}>如何获取邮箱授权码</h3>
          <button type="button" className="mail-howto-x" aria-label="关闭" onClick={() => dialogRef.current?.close()}>
            ×
          </button>
        </header>
        <div className="mail-howto-tabs" role="tablist" aria-label="邮箱">
          {AUTH_GUIDES.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={x.id === tab} onClick={() => setTab(x.id)}>
              {x.name}
            </button>
          ))}
        </div>
        <ol>
          {g.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p className="mail-howto-server">
          <span>服务器参考</span>
          <code>{g.server}</code>
        </p>
        <p className="mail-howto-warn">授权码一般只显示一次，请复制后直接粘贴到看板；如果泄露了，到邮箱设置里停用后重新生成。</p>
        <footer>
          <a className="btn-secondary btn-sm" href={g.url} target="_blank" rel="noreferrer noopener">
            {g.urlLabel} ↗
          </a>
          <button type="button" className="btn-primary btn-sm" onClick={() => dialogRef.current?.close()}>
            我知道了
          </button>
        </footer>
      </div>
    </dialog>
  );
}
