import { useState } from "react";
import { addOffsite, ApiError, removeOffsite, whenText, type BackupsInfo, type OffsiteTarget } from "../lib/backupsApi.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

/** v3 设置 → 备份 · 异地备份：把加密的备份再放一份到网盘同步文件夹、NAS。 */
export function OffsiteBackup({ info, onStart, onChange }: { info: BackupsInfo; onStart?: () => void; onChange: (next: BackupsInfo & { message: string }) => void }) {
  const [adding, setAdding] = useState(false);
  const [dropping, setDropping] = useState<OffsiteTarget | null>(null);
  const [dir, setDir] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const off = info.offsite;
  if (!off) return <span>由管理员设置</span>;
  // 开着异地备份却读不出密码：不会再复制，不能还显示「已开启」
  const stopped = off.targets.length > 0 && !info.encryption.on;
  const failing = off.targets.filter((t) => t.lastError).length;

  async function run(job: () => Promise<BackupsInfo & { message: string }>) {
    setBusy(true);
    setError("");
    onStart?.();
    try {
      onChange(await job());
      setAdding(false);
      setDropping(null);
      setDir("");
      setPw("");
    } catch (err) {
      // 只有密码不对才清掉重输；断网、文件夹不对的留着
      if (err instanceof ApiError && err.code === "wrong_password") setPw("");
      setError(err instanceof Error ? err.message : String(err));
      setDropping(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="backup-password offsite">
      <span className={stopped || failing ? "form-msg-error" : off.targets.length ? "backup-ok" : undefined} role={stopped ? "alert" : undefined}>
        {stopped
          ? "已停：读不出备份密码，不再往外复制；现在新做的本机备份也没有加密"
          : failing
            ? `已开启 ${off.targets.length} 处，其中 ${failing} 处没更新`
            : off.targets.length
              ? `已开启 ${off.targets.length} 处`
              : "未开启：备份只在这台电脑上，电脑坏了就都没了"}
      </span>
      {off.targets.length ? (
        <ul className="offsite-list">
          {off.targets.map((t) => (
            <li key={t.dir}>
              <code>{t.dir}</code>
              <small className={t.lastError && !stopped ? "form-msg-error" : undefined}>
                {t.lastError && !stopped
                  ? `没复制成：${t.lastError}。每半小时会再试一次。${t.newestAt ? `那边最新的是 ${whenText(t.newestAt)}。` : ""}`
                  : t.newestAt
                    ? `${t.files} 份 · 最新 ${whenText(t.newestAt)}${t.upToDate || stopped ? "" : " · 下次备份后更新"}`
                    : "还没有备份"}
              </small>
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setDropping(t)}>
                停用
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {!info.encryption.on ? (
        <small>
          {stopped
            ? "在上面重新设置备份密码，下次备份就会接着复制。以前放过去的备份，仍用当时的密码打开。"
            : "先在上面设置备份密码。放到网盘和 NAS 的文件里有全部订单和邮件，必须加密。"}
        </small>
      ) : adding ? (
        <form
          className="backup-password-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => addOffsite(dir, pw));
          }}
        >
          <label className="field">
            <span>文件夹</span>
            <input value={dir} disabled={busy} list="offsite-dirs" placeholder="网盘同步文件夹，或 \\NAS\共享\备份" onChange={(e) => setDir(e.target.value)} />
            <datalist id="offsite-dirs">
              {off.suggestions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <label className="field">
            <span>备份密码（按你记下来的输一遍）</span>
            <input type="password" autoComplete="off" value={pw} disabled={busy} onChange={(e) => setPw(e.target.value)} />
          </label>
          <p className="field-hint">
            会马上备份一份过去，再用你输的密码试着恢复一次（不动现在的数据），能打开才算开启。文件放在里面的
            shipment-board-backup 文件夹，保留最新 {info.schedule.keep} 份。
          </p>
          <div className="provider-actions">
            <button type="submit" className="btn-primary btn-sm" disabled={busy || !dir.trim() || !pw}>
              {busy ? "正在备份并试恢复…" : "开启"}
            </button>
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => { setAdding(false); setPw(""); setError(""); }}>
              取消
            </button>
          </div>
        </form>
      ) : off.targets.length < off.max ? (
        <div className="provider-actions">
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => setAdding(true)}>
            {off.targets.length ? "再加一处" : "开启异地备份"}
          </button>
        </div>
      ) : null}
      {error ? (
        <small className="form-msg-error" role="alert">
          {error}
        </small>
      ) : null}
      {dropping ? (
        <ConfirmDialog
          title="停用这处异地备份？"
          confirmLabel="停用"
          onCancel={() => setDropping(null)}
          onConfirm={() => {
            if (!busy) void run(() => removeOffsite(dropping.dir));
          }}
        >
          <p>以后的备份不再复制到这里，已经放过去的文件不删。</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
