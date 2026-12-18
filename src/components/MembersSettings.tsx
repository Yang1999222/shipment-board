import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  addMember,
  changeMember,
  changeMyPassword,
  fetchMe,
  fetchMembers,
  renameMe,
  type Me,
  type Member,
  type MemberRole,
} from "../lib/membersApi.ts";

const MIN_PASSWORD = 8;
const ROLE_LABEL: Record<MemberRole, string> = { admin: "管理员", member: "成员" };

/**
 * 设置 → 成员 (v1.7.0).
 * - 管理员 (the shared access password, or a member set to 管理员): add
 *   members, rename them, reset their password, make them 管理员, disable.
 * - 成员: their own name and password.
 * Members exist only on a board with an access password (BOARD_API_TOKEN).
 */
export function MembersSettings({ authRequired }: { authRequired: boolean }) {
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    void fetchMe().then(setMe);
  }, []);

  if (!authRequired) {
    return (
      <p className="field-hint">
        现在没有设置访问密码，只有这台电脑能打开看板，不分成员。要让同事各用自己的名字和密码登录，先设置访问密码（说明文档 README「让团队一起用」），再回到这里添加成员。
      </p>
    );
  }
  if (!me) return <p className="field-hint">正在读取…</p>;

  return (
    <>
      <p>
        当前登录：<b>{me.name}</b>（{me.kind === "member" ? ROLE_LABEL[me.role] : "管理员 · 访问密码"}）。
        每个人用自己的名字和密码登录，操作记录里会写明是谁做的。
      </p>
      {me.kind === "member" ? <MyAccount me={me} onRenamed={setMe} /> : null}
      {me.role === "admin" ? <MemberList myId={me.id} /> : null}
    </>
  );
}

function MyAccount({ me, onRenamed }: { me: Me; onRenamed: (me: Me) => void }) {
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

function MemberList({ myId }: { myId?: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((r: Awaited<ReturnType<typeof fetchMembers>>) => {
    if (r.ok) {
      setMembers(r.members);
      setError("");
    } else setError(r.message);
  }, []);
  const load = useCallback(() => fetchMembers().then(apply), [apply]);
  useEffect(() => {
    void fetchMembers().then(apply);
  }, [apply]);

  const act = async (
    run: () => Promise<{ ok: true } | { ok: false; message: string }>,
    done: string,
  ): Promise<boolean> => {
    setBusy(true);
    const r = await run();
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: done } : { ok: false, text: r.message });
    if (r.ok) await load();
    return r.ok;
  };

  if (error) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到成员：{error}
      </p>
    );
  }
  if (!members) return <p className="field-hint">正在读取成员…</p>;

  return (
    <div className="members-admin">
      <h4>成员（{members.length}）</h4>
      {members.length ? (
        <ul className="members-list">
          {members.map((m) => (
            <MemberRow key={m.id} member={m} isMe={m.id === myId} busy={busy} act={act} />
          ))}
        </ul>
      ) : (
        <p className="field-hint">还没有成员。现在大家都用同一个访问密码登录，操作记录里只显示「管理员」。</p>
      )}
      <AddMember busy={busy} act={act} />
      {msg ? (
        <p className={`form-msg ${msg.ok ? "form-msg-ok" : "form-msg-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
      <p className="field-hint">
        停用的成员不能再登录，已登录的也会马上退出；以前的操作记录仍显示他的名字。重设密码后，他要用新密码重新登录。访问密码（管理员）在 .env 里改。
      </p>
    </div>
  );
}

type Act = (
  run: () => Promise<{ ok: true } | { ok: false; message: string }>,
  done: string,
) => Promise<boolean>;

function MemberRow({ member: m, isMe, busy, act }: { member: Member; isMe: boolean; busy: boolean; act: Act }) {
  const [name, setName] = useState(m.name);
  const [resetting, setResetting] = useState(false);
  const [pw, setPw] = useState("");

  return (
    <li className="members-row" data-disabled={m.disabled ? "true" : "false"}>
      <div className="members-row-main">
        <input
          aria-label={`${m.name} 的名字`}
          value={name}
          maxLength={32}
          onChange={(e) => setName(e.target.value)}
        />
        {name.trim() && name.trim() !== m.name ? (
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy}
            onClick={() => void act(() => changeMember(m.id, { name }), `已改名为「${name.trim()}」。`)}
          >
            保存
          </button>
        ) : null}
        <select
          aria-label={`${m.name} 的角色`}
          value={m.role}
          disabled={busy}
          onChange={(e) => {
            const role = e.target.value as MemberRole;
            void act(() => changeMember(m.id, { role }), `「${m.name}」现在是${ROLE_LABEL[role]}。`);
          }}
        >
          <option value="member">成员</option>
          <option value="admin">管理员</option>
        </select>
        <span className={m.disabled ? "members-status-off" : "members-status-on"}>
          {m.disabled ? "已停用" : "启用"}
          {isMe ? " · 你自己" : ""}
        </span>
      </div>
      <div className="provider-actions">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setResetting((v) => !v)}>
          重设密码
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={busy}
          onClick={() =>
            void act(
              () => changeMember(m.id, { disabled: !m.disabled }),
              m.disabled ? `「${m.name}」已启用。` : `「${m.name}」已停用。`,
            )
          }
        >
          {m.disabled ? "启用" : "停用"}
        </button>
      </div>
      {resetting ? (
        <form
          className="members-inline"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => changeMember(m.id, { password: pw }), `「${m.name}」的密码已重设。`).then((ok) => {
              if (ok) {
                setPw("");
                setResetting(false);
              }
            });
          }}
        >
          <label className="field">
            <span>新密码（至少 {MIN_PASSWORD} 位）</span>
            <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </label>
          <button type="submit" className="btn-secondary btn-sm" disabled={busy || pw.length < MIN_PASSWORD}>
            保存密码
          </button>
        </form>
      ) : null}
    </li>
  );
}

function AddMember({ busy, act }: { busy: boolean; act: Act }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [role, setRole] = useState<MemberRole>("member");

  if (!open) {
    return (
      <div className="provider-actions">
        <button type="button" className="btn-secondary btn-sm" id="members-add" onClick={() => setOpen(true)}>
          + 添加成员
        </button>
      </div>
    );
  }
  return (
    <form
      className="members-add-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => addMember({ name, password: pw, role }), `已添加「${name.trim()}」。把名字和密码告诉他，他就能登录了。`).then(
          (ok) => {
            if (ok) {
              setName("");
              setPw("");
              setRole("member");
              setOpen(false);
            }
          },
        );
      }}
    >
      <label className="field">
        <span>名字</span>
        <input id="members-new-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>初始密码（至少 {MIN_PASSWORD} 位）</span>
        <input
          id="members-new-password-init"
          type="password"
          autoComplete="new-password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
      </label>
      <label className="field">
        <span>角色</span>
        <select id="members-new-role" value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
          <option value="member">成员</option>
          <option value="admin">管理员（还能管理成员）</option>
        </select>
      </label>
      <div className="provider-actions">
        <button type="submit" className="btn-primary btn-sm" disabled={busy || !name.trim() || pw.length < MIN_PASSWORD}>
          添加
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen(false)}>
          取消
        </button>
      </div>
    </form>
  );
}
