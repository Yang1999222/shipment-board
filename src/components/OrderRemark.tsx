import { useState } from "react";
import { setServerOrderRemark } from "../lib/ordersApi.ts";
import type { Shipment } from "../types.ts";

/**
 * 备注: the user's own note on an order. Stored in orders.remark, which only
 * this editor and the manual add form write, so mail ingest never touches it.
 */
export function OrderRemark({
  shipment,
  onSaved,
}: {
  shipment: Shipment;
  onSaved?: () => void | Promise<void>;
}) {
  const orderId = shipment.serverOrderId;
  const saved = shipment.remark || "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "error" } | null>(null);

  // Another order opened: leave edit mode and drop the message.
  const [shownOrder, setShownOrder] = useState(orderId);
  if (shownOrder !== orderId) {
    setShownOrder(orderId);
    setEditing(false);
    setDraft(saved);
    setMsg(null);
  }

  if (!orderId || shipment.source !== "server") return null;

  function startEdit() {
    setDraft(saved);
    setMsg(null);
    setEditing(true);
  }

  async function save(next: string) {
    setBusy(true);
    setMsg(null);
    try {
      const result = await setServerOrderRemark(orderId!, next);
      if (!result.ok) {
        setMsg({ text: result.message || "保存失败", tone: "error" });
        return;
      }
      await onSaved?.();
      setEditing(false);
      setMsg({ text: result.remark ? "备注已保存" : "备注已清空", tone: "ok" });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="order-remark" aria-labelledby="order-remark-heading">
      <div className="order-remark-head">
        <h4 id="order-remark-heading">备注</h4>
        {!editing ? (
          <button type="button" className="btn-ghost btn-sm" onClick={startEdit}>
            {saved ? "编辑" : "添加备注"}
          </button>
        ) : null}
      </div>

      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(draft);
          }}
        >
          <textarea
            className="order-remark-input"
            rows={3}
            maxLength={2000}
            value={draft}
            autoFocus
            disabled={busy}
            aria-label="备注内容"
            placeholder="写点只给自己看的：用途、要跟进的事、转运说明…"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void save(draft);
              }
            }}
          />
          <div className="order-remark-actions">
            <button type="submit" className="btn-primary btn-sm" disabled={busy}>
              {busy ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              取消
            </button>
            {saved ? (
              <button
                type="button"
                className="btn-ghost btn-sm order-remark-clear"
                disabled={busy}
                onClick={() => void save("")}
              >
                清空
              </button>
            ) : null}
            <span className="field-hint">Ctrl + Enter 保存 · Esc 取消</span>
          </div>
        </form>
      ) : saved ? (
        <p className="order-remark-text">{saved}</p>
      ) : (
        <p className="field-hint">还没有备注。邮件同步和导入不会改动这里的内容。</p>
      )}

      {msg ? (
        <p
          className={msg.tone === "ok" ? "form-msg form-msg-ok" : "form-msg form-msg-error"}
          role={msg.tone === "ok" ? "status" : "alert"}
        >
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
