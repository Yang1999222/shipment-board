import { useState } from "react";
import { patchServerOrderFields } from "../lib/ordersApi.ts";
import type { Shipment } from "../types.ts";

function productLines(shipment: Shipment): string[] {
  const fromList = (shipment.products || [])
    .map((p) => String(p || "").trim())
    .filter(Boolean);
  if (fromList.length) return fromList;
  const single = String(shipment.item || "").trim();
  return single ? [single] : [];
}

export function FieldLockNotes({
  shipment,
  onSaved,
}: {
  shipment: Shipment;
  onSaved?: () => void | Promise<void>;
}) {
  const orderId = shipment.serverOrderId;
  const locked = Boolean(shipment.fieldLocks?.notes?.locked);
  const [draft, setDraft] = useState(shipment.note || "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const products = productLines(shipment);

  // New order data (another order, or a newer row version) resets the draft.
  // Done during render rather than in an effect, so no stale frame shows.
  const sourceKey = `${shipment.serverOrderId}|${shipment.rowVersion}|${shipment.note || ""}`;
  const [draftSource, setDraftSource] = useState(sourceKey);
  if (draftSource !== sourceKey) {
    setDraftSource(sourceKey);
    setDraft(shipment.note || "");
    setMsg("");
  }

  if (!orderId || shipment.source !== "server") return null;

  async function saveAndLock() {
    setBusy(true);
    setMsg("");
    try {
      const result = await patchServerOrderFields(orderId!, {
        notes: draft,
        expectedVersion: shipment.rowVersion,
        reason: "detail_notes_lock",
      });
      if (!result.ok) {
        setMsg(result.message || "保存失败");
        return;
      }
      setMsg("已保存并锁定备注（自动重跑不会覆盖）");
      await onSaved?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function unlock() {
    setBusy(true);
    setMsg("");
    try {
      const result = await patchServerOrderFields(orderId!, {
        unlock: ["notes"],
        expectedVersion: shipment.rowVersion,
        reason: "detail_notes_unlock",
      });
      if (!result.ok) {
        setMsg(result.message || "解锁失败");
        return;
      }
      setMsg("已解除备注锁");
      await onSaved?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field-lock-notes">
      <div className="field-lock-notes-head">
        <h4>商品信息</h4>
        {locked ? (
          <span className="field-lock-badge" title="人工锁定">
            已锁定
            {shipment.fieldLocks?.notes?.lockedBy
              ? ` · ${shipment.fieldLocks.notes.lockedBy}`
              : ""}
          </span>
        ) : (
          <span className="field-lock-badge muted">未锁定</span>
        )}
      </div>

      <div className="field-lock-products" aria-label="产品全名">
        <p className="field-lock-products-label">产品</p>
        {products.length ? (
          <ul className="field-lock-products-list">
            {products.map((name) => (
              <li key={name} title={name}>
                {name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="field-hint">暂无可靠产品名（备注可能是邮件原文）</p>
        )}
      </div>

      {shipment.orderId ? (
        <p className="field-hint">
          订单号：<code>{shipment.orderId}</code>
        </p>
      ) : null}

      <label className="field-lock-notes-label">
        商品 / 邮件原文
        <textarea
          className="field-lock-textarea"
          rows={4}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="人工修正后保存即锁定，邮件重解析不会覆盖。自己的备注请写在上方「备注」"
          disabled={busy}
        />
      </label>
      <div className="field-lock-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={() => void saveAndLock()}
        >
          {busy ? "保存中…" : "保存并锁定"}
        </button>
        {locked ? (
          <button
            type="button"
            className="btn-ghost"
            disabled={busy}
            onClick={() => void unlock()}
          >
            解除锁定
          </button>
        ) : null}
      </div>
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
