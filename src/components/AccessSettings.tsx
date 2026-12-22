import { useState } from "react";
import { clearSensitiveClientStorage } from "../lib/aiSessions.ts";
import type { BoardSettings } from "../lib/settingsApi.ts";
import { logout } from "../lib/sessionApi.ts";
import { RemoteAccessGuide } from "./RemoteAccessGuide.tsx";

/**
 * 设置 →「访问与登录」: who can open the board, the addresses to give
 * colleagues, and 退出登录. Turning team access on or off is done in .env
 * (README「让团队一起用」), because it changes what the board listens on.
 */
export function AccessSettings({ settings }: { settings: BoardSettings }) {
  const a = settings.access;
  const [busy, setBusy] = useState(false);

  const signOut = async () => {
    setBusy(true);
    await logout();
    clearSensitiveClientStorage();
    window.location.reload();
  };

  return (
    <>
      <p>
        {a.lan
          ? a.authRequired
            ? "同一网络的电脑也能打开看板，打开时要输入访问密码。"
            : "看板对其他电脑开放了，但没有设置访问密码，所以其他电脑都会被拒绝。"
          : a.authRequired
            ? "只有这台电脑能打开看板，打开时要输入访问密码。"
            : "只有这台电脑能打开看板。"}
      </p>
      {a.lan && a.authRequired && a.urls.length ? (
        <p className="field-hint">
          同事在浏览器里打开：
          {a.urls.map((url) => (
            <code key={url} className="access-url">
              {url}
            </code>
          ))}
        </p>
      ) : null}
      {a.weakPassword ? (
        <p className="form-msg form-msg-warn">访问密码少于 12 位，能连上看板的人可以反复猜，建议换一个更长的。</p>
      ) : null}
      {!a.lan ? (
        <p className="field-hint">要让同一网络的同事也能用，见说明文档（README）里的「让团队一起用」。</p>
      ) : null}
      <RemoteAccessGuide access={a} />
      {a.authRequired ? (
        <div className="provider-actions">
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void signOut()}>
            {busy ? "正在退出…" : "退出登录"}
          </button>
        </div>
      ) : null}
    </>
  );
}
