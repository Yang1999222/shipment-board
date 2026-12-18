import { useState } from "react";
import { importSourceTexts } from "../lib/sourceImportApi.ts";

export function ManualImportPanel({
  apiOnline,
  onImported,
}: {
  apiOnline: boolean;
  onImported?: () => void | Promise<void>;
}) {
  const [text, setText] = useState("");
  const [subject, setSubject] = useState("");
  const [autoProcess, setAutoProcess] = useState(true);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function runImport() {
    setErr("");
    setMsg("");
    if (!text.trim()) {
      setErr("请先粘贴要导入的邮件或订单文本");
      return;
    }
    setLoading(true);
    try {
      const result = await importSourceTexts({
        text,
        subject: subject.trim() || undefined,
        process: autoProcess,
        split: !subject.trim(),
      });
      if (!result.ok) {
        setErr(result.message || "导入失败");
        return;
      }
      setMsg(
        `已导入：收到 ${result.received ?? 0} 段，新增 ${result.inserted ?? 0}，重复跳过 ${result.duplicates ?? 0}${
          autoProcess ? `，已处理 ${result.processed ?? 0}` : "（未自动处理）"
        }`,
      );
      setText("");
      await onImported?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  if (!apiOnline) {
    return (
      <section className="section import-section" aria-labelledby="import-heading">
        <div className="section-label">
          <h2 id="import-heading">手动导入</h2>
          <p>服务端离线时不可用；请先启动 API，或改用下方「新增订单」本机录入。</p>
        </div>
      </section>
    );
  }

  return (
    <section className="section import-section" aria-labelledby="import-heading">
      <div className="section-label">
        <h2 id="import-heading">手动导入</h2>
        <p>
          粘贴邮件 / 订单 / 物流文本写入来源库；多段用空行或 --- 分隔。自动处理后进核实队列或建单。
        </p>
      </div>

      <div className="paste-panel">
        <label className="field">
          <span>主题（可选；留空则取每段首行）</span>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="例如：已发货：ELECOM 鼠标"
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>导入文本</span>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={7}
            placeholder={`可粘贴一封或多封邮件正文。多段示例：\n\n已发货：某商品\n运单号 SF123…\n\n---\n\n已订购：另一件\n订单号 250-…`}
          />
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={autoProcess}
            onChange={(e) => setAutoProcess(e.target.checked)}
          />
          <span>导入后自动分类处理（营销忽略，物流进核实/建单）</span>
        </label>
        <div className="add-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={loading || !text.trim()}
            onClick={() => void runImport()}
          >
            {loading ? "导入中…" : "导入到系统"}
          </button>
          <span className="field-hint">内容哈希去重；同一段不会重复建档</span>
        </div>
      </div>

      {err ? (
        <p className="form-msg form-msg-error" role="alert">
          {err}
        </p>
      ) : null}
      {msg ? (
        <p className="form-msg form-msg-ok" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
