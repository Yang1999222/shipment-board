import { useState } from "react";
import { formatBytes } from "../lib/aboutApi.ts";
import {
  ApiError,
  snapshotLabel,
  waitForRestart,
  whenText,
  fetchHealth,
  type RestoreResponse,
  type Snapshot,
} from "../lib/backupsApi.ts";

/**
 * The list of snapshots with 「恢复到这一份」 and its confirmation, shared by
 * 设置 → 备份与恢复 and the 恢复模式 page.
 */
export function SnapshotList({
  snapshots,
  restore,
  onDone,
  recovery = false,
  limit = 8,
}: {
  snapshots: Snapshot[];
  restore: (id: string, password?: string) => Promise<RestoreResponse>;
  onDone: (message: string) => void;
  recovery?: boolean;
  limit?: number;
}) {
  const [showAll, setShowAll] = useState(false);
  const [asking, setAsking] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  /** Shown once the server says this backup needs a (different) password. */
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState("");

  if (snapshots.length === 0) {
    return <p className="field-hint">还没有任何备份。{recovery ? "" : "点「立即备份」做第一份。"}</p>;
  }
  const shown = showAll ? snapshots : snapshots.slice(0, limit);

  async function go(s: Snapshot) {
    setBusy("正在准备…");
    setError("");
    try {
      const before = (await fetchHealth())?.boot;
      const r = await restore(s.id, askPassword && password ? password : undefined);
      setAsking(null);
      setAskPassword(false);
      setPassword("");
      if (r.restarting) {
        setBusy(r.message);
        const back = await waitForRestart(before);
        if (back) {
          window.location.reload();
          return;
        }
        setBusy("");
        onDone("重启时间比平时长：稍等一下再刷新页面；如果打不开，关掉黑色窗口再双击「物流看板」。");
      } else {
        setBusy("");
        onDone(r.message);
      }
    } catch (err) {
      setBusy("");
      if (err instanceof ApiError && (err.code === "password_needed" || err.code === "wrong_password")) {
        setAskPassword(true);
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function open(s: Snapshot | null) {
    setError("");
    setAskPassword(false);
    setPassword("");
    setAsking(s);
  }

  return (
    <div className="snapshot-list">
      <table className="snapshot-table">
        <thead>
          <tr>
            <th scope="col">时间</th>
            <th scope="col">类型</th>
            <th scope="col">大小</th>
            <th scope="col">
              <span className="visually-hidden">操作</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.id} data-kind={s.kind}>
              <td>{whenText(s.at)}</td>
              <td>
                {snapshotLabel(s)}
                {s.encrypted ? (
                  <small className="snapshot-locked" title="用备份密码加密了">
                    {" "}
                    · 🔒 已加密
                  </small>
                ) : null}
              </td>
              <td>{formatBytes(s.bytes)}</td>
              <td>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={Boolean(busy)}
                  onClick={() => open(s)}
                >
                  恢复到这一份
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {snapshots.length > limit ? (
        <button type="button" className="btn-ghost btn-sm" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "收起" : `显示全部 ${snapshots.length} 份`}
        </button>
      ) : null}

      {asking ? (
        <div className="storage-ask" role="alertdialog" aria-labelledby="restore-ask-title">
          <p id="restore-ask-title">
            <b>
              恢复到 {whenText(asking.at)} 的{snapshotLabel(asking)}？
            </b>
          </p>
          <p>
            {recovery
              ? "现在打不开的数据库不会删除，会改名保留（pglite.before-restore）。"
              : "那之后录入或改动的内容会回到当时的样子。恢复前会先自动备份现在的数据，之后可以在这里换回来。"}
          </p>
          {askPassword ? (
            <label className="field">
              <span>备份解密口令（选填）</span>
              <input
                id="restore-password"
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="若导出时未加密可留空"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && password) void go(asking);
                }}
              />
              <small className="field-hint">只用来打开这一份备份，不会替换现在设置的备份密码。</small>
            </label>
          ) : null}
          <div className="provider-actions">
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={Boolean(busy) || (askPassword && !password)}
              onClick={() => void go(asking)}
            >
              {recovery ? "恢复并进入主界面" : "确认恢复"}
            </button>
            <button type="button" className="btn-ghost btn-sm" disabled={Boolean(busy)} onClick={() => open(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}
      {busy ? (
        <p className="storage-pending" role="status">
          {busy}
        </p>
      ) : null}
      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
