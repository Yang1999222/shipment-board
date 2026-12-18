import { useState } from "react";
import { downloadLedgerExport } from "../lib/ledgerApi.ts";

export function LedgerExportBar({ apiOnline }: { apiOnline: boolean }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function onExport() {
    if (!apiOnline || busy) return;
    setBusy(true);
    setMsg("正在导出正式台账…");
    try {
      const result = await downloadLedgerExport();
      if (result.ok) {
        setMsg(
          `已下载 ${result.filename}（约 ${Math.max(1, Math.round(result.bytes / 1024))} KB）。可用 npm run db:restore 对照恢复。`,
        );
      } else {
        setMsg(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ledger-export-bar" aria-label="台账导出">
      <p>
        正式台账备份：下载一致性 JSON（订单 / 包裹 / 事件 / 审计等），不含供应商密钥。
      </p>
      <div className="local-status-row">
        <button
          type="button"
          className="btn-secondary"
          disabled={!apiOnline || busy}
          onClick={() => void onExport()}
        >
          {busy ? "导出中…" : "下载台账 JSON"}
        </button>
      </div>
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
      {!apiOnline ? (
        <p className="field-hint">API 离线时无法导出服务端台账。</p>
      ) : null}
    </section>
  );
}
