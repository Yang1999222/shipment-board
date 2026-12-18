import { useState, type FormEvent } from "react";
import { GateChrome } from "../components/GateChrome.tsx";
import { login } from "../lib/sessionApi.ts";

/**
 * 登录: shown instead of the board when it has an access password
 * (BOARD_API_TOKEN, for team access) and this browser is not logged in.
 * On success the page reloads; the browser now holds the session cookie.
 * 成员 (v1.7.0) type their name and their own password; leaving the name
 * empty logs in with the shared access password (管理员).
 *
 * Stitch _15 chrome/copy; auth API unchanged (member name + password / access password).
 */
export function LoginPage({ expired = false }: { expired?: boolean }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hint, setHint] = useState<"recovery" | "wizard" | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError(name.trim() ? "请输入你的访问口令" : "请输入访问口令");
      return;
    }
    setBusy(true);
    setError("");
    const result = await login(password, remember, name);
    if (result.ok) {
      window.location.reload();
      return;
    }
    setBusy(false);
    setError(result.message);
  };

  return (
    <GateChrome
      cardClassName="login-panel"
      footer={
        <p>物流进度 · 输入访问口令后进入主界面</p>
      }
    >
      <div className="gate-card-head">
        <h1 id="login-title">登录工作台</h1>
        <p>
          {expired
            ? "登录已过期或已退出，请重新输入访问口令以解锁本地运单与物流追踪工作区。"
            : "输入访问口令以解锁本地运单与物流追踪工作区"}
        </p>
      </div>

      <form
        className="gate-form"
        aria-labelledby="login-title"
        onSubmit={(e) => void submit(e)}
      >
        <label className="field" htmlFor="login-name">
          <span>账号或成员标识</span>
          <input
            id="login-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="username"
            autoFocus
            spellCheck={false}
            maxLength={64}
            placeholder="成员名；管理员用访问口令可留空"
          />
        </label>

        <div className="gate-field-block">
          <div className="gate-field-label-row">
            <label className="field-label" htmlFor="login-password">
              访问口令
            </label>
            <button
              type="button"
              className="gate-text-link"
              onClick={() => setHint((h) => (h === "recovery" ? null : "recovery"))}
            >
              忘记口令 / 从备份恢复
            </button>
          </div>
          <div className="gate-password-wrap">
            <input
              id="login-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              spellCheck={false}
              maxLength={512}
              placeholder={name.trim() ? "输入成员口令" : "输入工作台访问口令"}
            />
            <button
              type="button"
              className="gate-password-toggle"
              aria-label={showPassword ? "隐藏口令" : "显示口令"}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? "隐藏" : "显示"}
            </button>
          </div>
        </div>

        <label className="check-row" htmlFor="login-remember">
          <input
            id="login-remember"
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          在当前浏览器保持会话
        </label>

        {hint === "recovery" ? (
          <p className="gate-inline-hint" role="note">
            访问口令由本机环境变量或设置里配置；忘记时请向管理这台看板的人询问。
            若数据库打不开，看板会自动进入「恢复工作台数据」页，可从服务器备份快照恢复。
            日常备份与恢复在登录后「设置 → 备份与恢复」。
          </p>
        ) : null}

        {error ? (
          <p className="form-msg form-msg-error" role="alert">
            {error}
          </p>
        ) : null}

        <button type="submit" className="btn-primary gate-primary" disabled={busy}>
          {busy ? "正在登录…" : "登录并进入主界面"}
        </button>
      </form>

      <div className="gate-card-foot">
        <span>尚未初始化工作区？</span>
        <button
          type="button"
          className="gate-text-link"
          onClick={() => setHint((h) => (h === "wizard" ? null : "wizard"))}
        >
          启动首次向导 →
        </button>
      </div>
      {hint === "wizard" ? (
        <p className="gate-inline-hint" role="note">
          首次登录且尚未完成设置时，会自动打开「欢迎使用物流进度工作台」向导；也可登录后在「设置」里重新打开。
        </p>
      ) : null}
    </GateChrome>
  );
}
