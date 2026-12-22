import { useState, type FormEvent } from "react";
import { changeMyPassword, renameMe, type Me } from "../lib/membersApi.ts";

export const MIN_PASSWORD = 8;

/** 改自己的名字和密码：设置 → 成员、帮手的「我的账号」共用。 */
export function MyAccount({ me, onRenamed }: { me: Me; onRenamed: (me: Me) => void }) {
  const [name, setName] = useState(me.name);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await renameMe(name);
    setBusy(false);
    if (r.ok) {
      onRenamed(r.user);
      setMsg({ ok: true, text: "名字已改。" });
    } else setMsg({ ok: false, text: r.message });
  };

  const tooShort = next.length > 0 && next.length < MIN_PASSWORD;
  const mismatch = again.length > 0 && next !== again;

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (tooShort || mismatch || !current || !next) return;
    setBusy(true);
    const r = await changeMyPassword(current, next);
    setBusy(false);
    if (r.ok) {
      // The old session is signed with the old password: log in again.
      window.location.reload();
      return;
    }
    setMsg({ ok: false, text: r.message });
  };

  return (
    <div className="members-me">
      <h4>我的账号</h4>
      <form className="members-inline" onSubmit={(e) => void rename(e)}>
        <label className="field">
          <span>我的名字</span>
          <input id="members-my-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit" className="btn-secondary btn-sm" disabled={busy || !name.trim() || name.trim() === me.name}>
          保存名字
        </button>
      </form>
      <form className="members-password" onSubmit={(e) => void changePassword(e)}>
        <label className="field">
          <span>当前密码</span>
          <input
            id="members-current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <label className="field">
          <span>新密码（至少 {MIN_PASSWORD} 位）</span>
          <input
            id="members-new-password"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <label className="field">
          <span>再输一次</span>
          <input
            id="members-new-password-again"
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
          />
        </label>
        {tooShort ? <small className="form-msg-error">至少 {MIN_PASSWORD} 位。</small> : null}
        {mismatch ? <small className="form-msg-error">两次输入的不一样。</small> : null}
        <div className="provider-actions">
          <button
            type="submit"
            className="btn-secondary btn-sm"
            disabled={busy || !current || !next || tooShort || next !== again}
          >
            修改密码
          </button>
          <small className="field-hint">改完要用新密码重新登录。</small>
        </div>
      </form>
      {msg ? (
        <p className={`form-msg ${msg.ok ? "form-msg-ok" : "form-msg-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
