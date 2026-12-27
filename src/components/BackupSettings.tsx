import { useCallback, useEffect, useState } from "react";
import {
  backupNow,
  cancelRestore,
  fetchBackups,
  removeBackupPassword,
  restartAndReload,
  setBackupPassword,
  restoreBackup,
  snapshotLabel,
  whenText,
  type BackupsInfo,
} from "../lib/backupsApi.ts";
import { OffsiteBackup } from "./OffsiteBackup.tsx";
import { SnapshotList } from "./RestoreFlow.tsx";

/**
 * 设置 → 备份与恢复: database self-check, backups (daily + 升级前 / 恢复前),
 * going back to one, and the upgrade history.
 */
export function BackupSettings() {
  const [info, setInfo] = useState<BackupsInfo | null>(null);
  const [error, setError] = useState("");
  /** low：恢复是在备份列表下面点的，结果也写在列表下面 */
  const [msg, setMsgState] = useState<{ text: string; bad: boolean; low: boolean } | null>(null);
  const setMsg = (text: string, bad = false, low = false) => setMsgState(text ? { text, bad, low } : null);
  const failed = (err: unknown) => setMsg(err instanceof Error ? err.message : String(err), true);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    fetchBackups()
      .then((next) => {
        setInfo(next);
        setError("");
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);
  useEffect(load, [load]);

  if (error) {
    return (
      <p className="form-msg form-msg-error" role="alert">
        读不到备份信息：{error}
      </p>
    );
  }
  if (!info) return <p className="field-hint">加载中…</p>;

  const check = info.check;
  const pendingSnap = info.pending ? info.snapshots.find((s) => s.id === info.pending!.id) : null;
  const byName = new Map(info.snapshots.map((s) => [s.name, s]));
  const result = msg ? (
    <p className={msg.bad ? "form-msg form-msg-error" : "form-msg"} role={msg.bad ? "alert" : "status"}>
      {msg.text}
    </p>
  ) : null;

  return (
    <div className="backup-settings">
      <dl className="storage-facts">
        <dt>数据库自检</dt>
        <dd>
          {check ? (
            <>
              <span className={check.ok ? "backup-ok" : "form-msg-error"}>
                {check.ok ? "✓ 正常" : "发现问题"}
                <small>
                  {" "}
                  · {check.tables} 张表全部可读 · 用时 {check.ms} ms · {whenText(check.at)}
                </small>
              </span>
              {check.problems.map((p) => (
                <small key={p} className="form-msg-error">
                  {p}
                </small>
              ))}
            </>
          ) : (
            <span>正在查，过几秒再看</span>
          )}
          <small>每次启动都会检查一遍，有问题时看板会进入恢复模式，让你选一份备份恢复。</small>
        </dd>
        <dt>自动备份</dt>
        <dd>
          <span>
            {info.schedule.enabled
              ? `每 ${info.schedule.everyHours} 小时一次，保留 ${info.schedule.keep} 份`
              : "已关闭（BACKUP_INTERVAL_HOURS=0）"}
          </span>
          {info.schedule.waitingForIdle ? (
            <small>到点了，等你停下来几分钟再备份（最多推迟 3 小时）</small>
          ) : info.schedule.nextAt ? (
            <small>下次：{whenText(info.schedule.nextAt)}</small>
          ) : null}
          {info.schedule.lastError ? <small className="form-msg-error">上次失败：{info.schedule.lastError}</small> : null}
          <small>升级前、恢复前会另外自动备份一份（保留 10 份），不占每日备份的名额。</small>
        </dd>
        <dt>备份加密</dt>
        <dd>
          <BackupPassword
            info={info}
            onStart={() => setMsg("")}
            onChange={(next) => {
              setInfo(next);
              setMsg(next.message);
            }}
          />
        </dd>
        <dt>异地备份</dt>
        <dd>
          <OffsiteBackup
            info={info}
            onStart={() => setMsg("")}
            onChange={(next) => {
              setInfo(next);
              setMsg(next.message);
            }}
          />
        </dd>
      </dl>

      {info.pending ? (
        <div className="storage-pending" role="status">
          <p>
            已选择恢复到{" "}
            <b>{pendingSnap ? `${whenText(pendingSnap.at)} 的${snapshotLabel(pendingSnap)}` : info.pending.id}</b>
            ，{info.canRestart ? "重启看板后生效。" : "关掉黑色窗口再重新打开看板后生效。"}
          </p>
          <div className="provider-actions">
            {info.canRestart ? (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={Boolean(busy)}
                onClick={() => {
                  setBusy("看板正在重启…");
                  setMsg("");
                  void restartAndReload(setBusy).catch((err) => {
                    setBusy("");
                    failed(err);
                  });
                }}
              >
                立即重启
              </button>
            ) : null}
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={Boolean(busy)}
              onClick={() => {
                setBusy("正在取消恢复…");
                setMsg("");
                void cancelRestore()
                  .then((next) => {
                    setInfo(next);
                    setMsg(next.message);
                  })
                  .catch(failed)
                  .finally(() => setBusy(""));
              }}
            >
              取消恢复
            </button>
          </div>
        </div>
      ) : null}

      {info.last ? (
        <p className={info.last.ok ? "field-hint" : "form-msg form-msg-error"}>
          上次恢复（{whenText(info.last.at)}）：{info.last.ok ? "成功。" : "失败，数据没动。"}
          {info.last.message}
        </p>
      ) : null}

      {info.upgrades.length ? (
        <div className="backup-upgrades">
          <h4>版本记录</h4>
          <ul>
            {info.upgrades.slice(0, 5).map((u) => {
              const snap = u.backup ? byName.get(u.backup) : undefined;
              return (
                <li key={`${u.at}-${u.to}`}>
                  {whenText(u.at)}：{u.rollback ? "回到" : "升级到"} <b>v{u.to}</b>
                  {u.from ? `（原来 v${u.from}）` : "（原来是旧版本）"}
                  {u.migrations.length ? ` · 更新了数据库结构 ${u.migrations.length} 项` : ""}
                  {snap && !u.rollback ? (
                    <small> · 升级前的数据已备份，可在下面的列表里「恢复到这一份」</small>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="field-hint">
            代码也要回到上个版本时：关掉看板，双击项目文件夹里的 <b>回到上个版本.bat</b>（或 <code>npm run rollback</code>），
            窗口里选只退代码（升级后录的都留着），还是代码和数据一起回到升级前。升级用 <b>升级看板.bat</b>（<code>npm run upgrade</code>）。
          </p>
        </div>
      ) : null}

      <div className="provider-actions">
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={Boolean(busy)}
          onClick={() => {
            setBusy("正在备份…");
            setMsg("");
            void backupNow()
              .then((r) => {
                setMsg(r.ok ? "已备份。" : r.message || "备份失败", !r.ok);
                load();
              })
              .catch(failed)
              .finally(() => setBusy(""));
          }}
        >
          立即备份
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={load}>
          刷新
        </button>
      </div>
      {busy ? (
        <p className="field-hint" role="status">
          {busy}
        </p>
      ) : null}
      {msg?.low ? null : result}

      <SnapshotList
        snapshots={info.snapshots}
        restore={restoreBackup}
        onDone={(text) => {
          setMsg(text, false, true);
          load();
        }}
      />
      {msg?.low ? result : null}
    </div>
  );
}

/**
 * 备份密码: later backups are encrypted with it (AES-256-GCM). The password is
 * never sent back to the page; existing backups stay as they are.
 */
function BackupPassword({
  info,
  onStart,
  onChange,
}: {
  info: BackupsInfo;
  /** 开始做下一件事：上一件的结果先收掉 */
  onStart: () => void;
  onChange: (next: BackupsInfo & { message: string }) => void;
}) {
  const enc = info.encryption;
  const [editing, setEditing] = useState(false);
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (enc.fromEnv) {
    return (
      <>
        <span className="backup-ok">🔒 已加密（备份密码写在 .env 的 BACKUP_PASSWORD 里）</span>
        <small>要更换或取消，改 .env 后重新打开看板。</small>
      </>
    );
  }

  const tooShort = pw.length > 0 && pw.trim().length < enc.minLength;
  const mismatch = again.length > 0 && pw !== again;

  async function save() {
    setBusy(true);
    setError("");
    onStart();
    try {
      const next = await setBackupPassword(pw);
      setEditing(false);
      setPw("");
      setAgain("");
      onChange(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm("取消备份加密？之后的备份不再加密；以前加密的备份仍要用原来的密码打开。")) return;
    setBusy(true);
    setError("");
    onStart();
    try {
      onChange(await removeBackupPassword());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="backup-password">
      <span className={enc.on ? "backup-ok" : undefined}>
        {enc.on ? "🔒 已加密：新做的备份要用备份密码才能打开" : "未加密：备份文件里是全部订单和邮件原文，任何拿到文件的人都能读"}
      </span>
      {!editing ? (
        <div className="provider-actions">
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => setEditing(true)}>
            {enc.on ? "更换备份密码" : "设置备份密码"}
          </button>
          {enc.on ? (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void remove()}>
              取消加密
            </button>
          ) : null}
        </div>
      ) : (
        <form
          className="backup-password-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!tooShort && !mismatch && pw && pw === again) void save();
          }}
        >
          <label className="field">
            <span>备份密码（至少 {enc.minLength} 位）</span>
            <input
              id="backup-password"
              type="password"
              autoComplete="new-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
          </label>
          <label className="field">
            <span>再输一次</span>
            <input
              id="backup-password-again"
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </label>
          {tooShort ? <small className="form-msg-error">至少 {enc.minLength} 位。</small> : null}
          {mismatch ? <small className="form-msg-error">两次输入的不一样。</small> : null}
          <p className="field-hint">
            <b>请把这个密码记在别处（例如密码管理器）。</b>忘了它，加密的备份就打不开，谁也找不回来。
            它保存在这台电脑的数据文件夹里，不会进备份文件，所以把备份放到网盘也不会泄露。
            {enc.on ? "更换后，以前的备份仍要用旧密码打开。" : "已有的备份不会变；以后的备份才加密。"}
          </p>
          <div className="provider-actions">
            <button
              type="submit"
              className="btn-primary btn-sm"
              disabled={busy || !pw || tooShort || pw !== again}
            >
              {busy ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setPw("");
                setAgain("");
                setError("");
              }}
            >
              取消
            </button>
          </div>
        </form>
      )}
      {error ? (
        <small className="form-msg-error" role="alert">
          {error}
        </small>
      ) : null}
    </div>
  );
}
