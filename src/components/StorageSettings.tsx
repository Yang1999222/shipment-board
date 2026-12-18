import { useState } from "react";
import { restartAndReload } from "../lib/backupsApi.ts";
import { StorageError, saveStorage, type BoardSettings, type StorageInput, type StorageSource } from "../lib/settingsApi.ts";

const SOURCE: Record<StorageSource, string> = {
  default: "默认（项目文件夹里的 data）",
  settings: "在本页设置",
  env: "由 .env 设定（本页不能改）",
};

const BACKUP_SOURCE: Record<StorageSource, string> = {
  ...SOURCE,
  default: "默认（数据文件夹里的 backups）",
};

type Ask = { code: "cloud" | "has_data"; message: string; input: StorageInput };

/**
 * 数据存放位置: one data folder (database + settings) and one backup folder.
 * A browser cannot hand over a real folder path, so the path is typed or
 * pasted (from the Explorer address bar).
 */
export function StorageSettings({
  settings,
  onSaved,
}: {
  settings: BoardSettings;
  onSaved: (next: BoardSettings) => void;
}) {
  const st = settings.storage;
  const [dataDir, setDataDir] = useState("");
  const [backupDir, setBackupDir] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  async function submit(input: StorageInput) {
    setSaving(true);
    setMsg(null);
    setAsk(null);
    try {
      const next = await saveStorage(input);
      onSaved(next);
      setMsg({ ok: true, text: next.result.message });
      if (input.dataDir !== undefined) setDataDir("");
      if (input.backupDir !== undefined) setBackupDir("");
    } catch (err) {
      if (err instanceof StorageError && (err.code === "cloud" || err.code === "has_data")) {
        setAsk({ code: err.code, message: err.message, input });
      } else {
        setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      setSaving(false);
    }
  }

  const dataLocked = st.dataDir.source === "env";
  const backupLocked = st.backupDir.source === "env";

  return (
    <div className="storage-settings">
      <dl className="storage-facts">
        <dt>数据文件夹</dt>
        <dd>
          <code>{st.dataDir.current}</code>
          <small>{SOURCE[st.dataDir.source]}</small>
          {st.dataDir.cloud ? <small className="form-msg-error">⚠ 在网盘同步目录里，可能损坏数据库；加密钥匙也会一起同步上去</small> : null}
        </dd>
        <dt>备份文件夹</dt>
        <dd>
          <code>{st.backupDir.current}</code>
          <small>
            {BACKUP_SOURCE[st.backupDir.source]}
            {st.backupDir.cloud ? " · 在网盘里，会自动同步到云端" : ""}
          </small>
        </dd>
      </dl>

      {st.pending ? (
        <p className="storage-pending" role="status">
          已选择新的数据文件夹 <code>{st.pending.to}</code>。
          {settings.canRestart ? (
            <>
              <b>重启看板</b>后会把数据复制过去，旧文件保留。{" "}
              <button
                type="button"
                className="btn-secondary btn-sm about-reload"
                disabled={saving}
                onClick={() => {
                  setSaving(true);
                  setMsg({ ok: true, text: "看板正在重启…" });
                  void restartAndReload((text) => setMsg({ ok: true, text })).catch((err) => {
                    setSaving(false);
                    setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
                  });
                }}
              >
                立即重启
              </button>
            </>
          ) : (
            <>
              <b>关掉黑色窗口再重新打开看板</b>后会把数据复制过去，旧文件保留。
            </>
          )}
        </p>
      ) : null}
      {st.lastMove ? (
        <p className={st.lastMove.ok ? "field-hint" : "form-msg form-msg-error"}>
          上次搬移（{st.lastMove.at.slice(0, 16).replace("T", " ")}）：{st.lastMove.ok ? "成功" : "失败"}，
          {st.lastMove.message}
          {st.lastMove.ok ? `。旧位置 ${st.lastMove.from} 的文件没有删除，确认正常后可以自己删掉。` : ""}
        </p>
      ) : null}

      <p className="field-hint">
        路径可以在文件资源管理器的地址栏复制，例如 <code>D:\物流看板数据</code>。文件夹不存在会自动创建。
        建议：数据放本地文件夹，备份放网盘同步目录（如 OneDrive），这样自动有一份异地备份。
      </p>

      <form
        className="storage-row"
        onSubmit={(e) => {
          e.preventDefault();
          void submit({ dataDir });
        }}
      >
        <label className="field">
          <span>新的数据文件夹</span>
          <input
            value={dataDir}
            onChange={(e) => setDataDir(e.target.value)}
            placeholder={dataLocked ? "由 .env 设定" : "D:\\物流看板数据"}
            disabled={dataLocked || saving}
            spellCheck={false}
          />
        </label>
        <div className="provider-actions">
          <button type="submit" className="btn-primary btn-sm" disabled={dataLocked || saving || !dataDir.trim()}>
            改到这里
          </button>
          {st.dataDir.source === "settings" || st.pending ? (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={saving}
              onClick={() => void submit({ dataDir: null })}
            >
              恢复默认
            </button>
          ) : null}
        </div>
      </form>

      <form
        className="storage-row"
        onSubmit={(e) => {
          e.preventDefault();
          void submit({ backupDir });
        }}
      >
        <label className="field">
          <span>新的备份文件夹</span>
          <input
            value={backupDir}
            onChange={(e) => setBackupDir(e.target.value)}
            placeholder={backupLocked ? "由 .env 设定" : "D:\\OneDrive\\物流看板备份"}
            disabled={backupLocked || saving}
            spellCheck={false}
          />
        </label>
        <div className="provider-actions">
          <button type="submit" className="btn-primary btn-sm" disabled={backupLocked || saving || !backupDir.trim()}>
            改到这里
          </button>
          {st.backupDir.source === "settings" ? (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={saving}
              onClick={() => void submit({ backupDir: null })}
            >
              恢复默认
            </button>
          ) : null}
        </div>
      </form>

      {ask ? (
        <div className="storage-ask" role="alertdialog" aria-label="确认数据文件夹">
          <p>{ask.message}</p>
          <div className="provider-actions">
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={saving}
              onClick={() =>
                void submit(ask.code === "cloud" ? { ...ask.input, acceptCloud: true } : { ...ask.input, useExisting: true })
              }
            >
              {ask.code === "cloud" ? "我知道风险，仍然使用" : "改用那一份数据"}
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setAsk(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      {msg ? (
        <p className={msg.ok ? "form-msg form-msg-ok" : "form-msg form-msg-error"} role="status">
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
