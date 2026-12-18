import { useCallback, useEffect, useState } from "react";
import { copyText } from "../lib/aboutApi.ts";
import {
  fetchRecovery,
  restartAndReload,
  restoreFromRecovery,
  whenText,
  type RecoveryInfo,
} from "../lib/backupsApi.ts";
import { version as appVersion } from "../../package.json";
import { GateChrome } from "../components/GateChrome.tsx";
import { SnapshotList } from "../components/RestoreFlow.tsx";

function isRecoveryPreview(): boolean {
  return (
    typeof location !== "undefined" &&
    /^#\/preview\/recovery\/?$/.test(String(location.hash || ""))
  );
}

const RECOVERY_PREVIEW_INFO: RecoveryInfo = {
  recovery: {
    kind: "open_failed",
    message: "演示：当前环境未进入恢复模式，可浏览 Stitch 恢复页布局。",
    at: new Date().toISOString(),
    detail: [],
  },
  version: appVersion,
  database: "data/pglite",
  snapshots: [],
  pending: null,
  last: null,
  canRestart: false,
};

const TITLE: Record<NonNullable<RecoveryInfo["recovery"]>["kind"], string> = {
  open_failed: "数据库打不开",
  check_failed: "数据库自检发现问题",
  upgrade_backup: "升级前的自动备份没有成功",
};

/**
 * 恢复模式: shown instead of the board when the server could not open the
 * database. Lists the backups to go back to; nothing is deleted.
 *
 * Stitch _16 chrome/copy around the real /api/recovery snapshot restore flow.
 */
export function RecoveryPage() {
  const [info, setInfo] = useState<RecoveryInfo | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  /** Mock has two tabs; only server snapshots are wired. */
  const [tab, setTab] = useState<"backup" | "key">("backup");

  const load = useCallback(() => {
    if (isRecoveryPreview()) {
      setInfo(RECOVERY_PREVIEW_INFO);
      setError("");
      return;
    }
    fetchRecovery()
      .then((next) => {
        setInfo(next);
        setError("");
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);
  useEffect(load, [load]);

  const r = info?.recovery;
  return (
    <GateChrome
      wide
      cardClassName="recovery-panel"
      footer={
        <p>物流进度 · 恢复模式仅在本机服务端执行，不会删除当前数据库文件</p>
      }
    >
      {isRecoveryPreview() ? (
        <a className="gate-text-link gate-back-link" href="#/preview/login">
          ← 返回登录
        </a>
      ) : null}

      <div className="gate-card-head">
        <p className="gate-eyebrow" role="status">
          {r ? (isRecoveryPreview() ? "看板处于恢复模式" : TITLE[r.kind]) : "看板处于恢复模式"}
        </p>
        <h1 id="recovery-title">恢复工作台数据</h1>
        <p>导入本地备份快照或使用恢复密钥重建访问权限</p>
      </div>

      {error && !isRecoveryPreview() ? (
        <p className="form-msg form-msg-error">{error}</p>
      ) : null}
      {!info ? <p className="field-hint">加载中…</p> : null}

      {r && !isRecoveryPreview() ? (
        <div className="recovery-detail">
          <p>
            {r.kind === "upgrade_backup"
              ? "为了安全，这次没有更新数据库，你的数据还是原来的样子。检查备份文件夹能不能写、磁盘有没有满，然后重新打开看板；也可以先恢复一份备份。"
              : "看板没法正常读取数据，所以先停在这里，不会再写入任何东西。可以从下面选一份备份恢复（通常选最新的一份）；现在的数据库文件不会被删除。"}
          </p>
          <pre className="error-panel-msg">
            {r.message}
            {r.detail.length ? `\n${r.detail.join("\n")}` : ""}
          </pre>
          <p className="field-hint">
            数据库位置：<code>{info?.database}</code> · 看板 v{info?.version} · {whenText(r.at)}
          </p>
        </div>
      ) : null}

      {info?.last ? (
        <p className={info.last.ok ? "field-hint" : "form-msg form-msg-error"}>
          上次恢复（{whenText(info.last.at)}）：{info.last.message}
        </p>
      ) : null}
      {info?.pending ? (
        <p className="storage-pending" role="status">
          已选择恢复，{info.canRestart ? "正在等看板重启…" : "关掉黑色窗口再重新打开看板后生效。"}
        </p>
      ) : null}

      <div className="recovery-tabs" role="tablist" aria-label="恢复方式">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "backup"}
          className="recovery-tab"
          data-active={tab === "backup" ? "true" : undefined}
          onClick={() => setTab("backup")}
        >
          从备份文件恢复
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "key"}
          className="recovery-tab"
          data-active={tab === "key" ? "true" : undefined}
          onClick={() => setTab("key")}
        >
          恢复密钥重置
        </button>
      </div>

      {tab === "backup" && info ? (
        <div className="recovery-backup-panel">
          <h2 className="recovery-section-title">选择备份快照</h2>
          {isRecoveryPreview() ? (
            <>
              <div className="recovery-upload-zone" role="presentation">
                <p className="recovery-upload-title">点击选择或拖拽 .json 备份文件</p>
                <p className="field-hint">演示布局：真实恢复请使用下方服务器快照列表。</p>
              </div>
              <p className="recovery-demo-file mono tabular-nums">
                logistics-backup-demo.json · 1.8 MB
              </p>
              <label className="field">
                <span>备份解密口令（选填）</span>
                <input type="password" placeholder="若导出时未加密可留空" disabled />
              </label>
              <button type="button" className="btn-primary gate-primary" disabled>
                恢复并进入主界面
              </button>
            </>
          ) : (
            <>
              <p className="field-hint">
                以下为服务器备份目录中的快照（非浏览器拖拽上传）。选一份后确认即可恢复并重启进入主界面。
              </p>
              <SnapshotList
                snapshots={info.snapshots}
                restore={restoreFromRecovery}
                recovery
                onDone={(text) => {
                  setMsg(text);
                  load();
                }}
              />
            </>
          )}
        </div>
      ) : null}

      {tab === "key" ? (
        <div className="recovery-key-panel" role="note">
          <p className="field-hint">
            Stitch 稿中的「恢复密钥重置」尚未接入：本机看板用访问口令（环境变量 / 设置）与服务器备份快照恢复，不支持单独的工作区恢复密钥。
            请改用「从备份文件恢复」，或修好数据库/磁盘后「重新启动看板」。
          </p>
        </div>
      ) : null}

      <div className="provider-actions recovery-actions">
        {info?.canRestart ? (
          <button
            type="button"
            className="btn-primary gate-primary"
            onClick={() => void restartAndReload(setMsg).catch((e) => setMsg(String(e)))}
          >
            重新启动看板
          </button>
        ) : null}
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={() =>
            void copyText(
              [`看板恢复模式 v${info?.version ?? "?"}`, r?.message ?? "", ...(r?.detail ?? []), `数据库：${info?.database ?? ""}`].join("\n"),
            ).then((ok) => setMsg(ok ? "已复制，可以发给维护的人。" : "复制失败，请截图。"))
          }
        >
          复制错误信息
        </button>
      </div>

      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}

      <div className="gate-info-callout">
        <p>
          恢复操作在本机服务端执行。当前打不开的数据库不会删除，会改名保留。若仍需保留未导出的草稿，请先完成导出后再导入快照。
        </p>
      </div>
    </GateChrome>
  );
}
