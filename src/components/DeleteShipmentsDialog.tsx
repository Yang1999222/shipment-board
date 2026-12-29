import { useEffect, useId, useRef, useState } from "react";
import { stageChipFor } from "../lib/forwardingApi.ts";
import { deleteNote } from "../../shared/domain/deletePreview.ts";
import { inTransit, previewDelete, watchPreview, type PreviewState } from "../lib/trashApi.ts";
import type { Shipment } from "../types.ts";
import { useNow } from "../lib/useNow.ts";
import { StatusLight } from "./StatusLight.tsx";

/** 列表里最多列这么多个，其余写「等 N 个」。 */
const LIST_MAX = 6;

/**
 * v2.31.0 删除运单确认（Stitch「我的转运 · 删除运单确认」「运单详情 · 删除确认（运输中）」）。
 * Esc / 点遮罩 = 取消；打开时焦点在「取消」上。删除是软删除，30 天内可恢复。
 * v3.13.0：库存表格里删的，这一单不止一件货时说清楚一共几件，也能只去掉点的那一件（onOnlyOne）。
 * v3.11：打开时先查包裹上记着多少税费、转运费，有才说。只删一单里的几个包裹时，账单跟着订单留着，不问「账单要不要删」。
 */
export function DeleteShipmentsDialog({
  shipments,
  busy,
  onConfirm,
  onCancel,
  onOnlyOne,
}: {
  shipments: Shipment[];
  busy?: boolean;
  /** 只去掉点的那一件，不删整单 */
  onOnlyOne?: () => void;
  onConfirm: (opts: { withBill: boolean }) => void;
  onCancel: () => void;
}) {
  const [withBill, setWithBill] = useState(false);
  const [info, setInfo] = useState<PreviewState>(null);
  const first = useRef(shipments);
  useEffect(() => watchPreview(previewDelete(first.current), setInfo), []);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const now = useNow();
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);
  const n = shipments.length;
  const moving = shipments.filter(inTransit);
  const shown = shipments.slice(0, LIST_MAX);
  const checking = info === null || info === "slow";
  const known = checking || info === "error" ? null : info;
  const note = known ? deleteNote(known, n) : "";
  const askBill = info === "error" || Boolean(known?.orders);
  return (
    <div className="confirm-backdrop" onClick={busy ? undefined : onCancel}>
      <div
        className="confirm-dialog del-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="del-head">
          <span className="del-icon" aria-hidden="true">
            <TrashIcon />
          </span>
          <h3 id={titleId}>{n === 1 ? "删除这个运单？" : `删除 ${n} 个运单？`}</h3>
          <button type="button" className="del-x" aria-label="关闭" disabled={busy} onClick={onCancel}>
            ×
          </button>
        </header>
        {moving.length ? (
          <p className="del-warn" role="note">
            <span aria-hidden="true">⚠</span>
            {n === 1
              ? `该运单仍在运输中（${stageChipFor(moving[0]!, now).text}）`
              : `其中 ${moving.length} 个仍在运输中，删除后不会再收到它们的物流更新`}
          </p>
        ) : null}
        <ul className="del-list">
          {shown.map((s) => {
            const chip = stageChipFor(s, now);
            const name = s.item || s.name || "（未命名商品）";
            return (
              <li key={s.pageId || s.id}>
                <span className="del-thumb" aria-hidden="true">
                  {[...name][0]}
                </span>
                <span className="del-name">
                  <strong title={name}>{name}</strong>
                  <code>{s.trackingNo || "没有单号"}</code>
                </span>
                <span className="pk-state">
                  <StatusLight light={chip.light} />
                  <span className="fwd-chip" data-tone={chip.tone}>
                    {chip.text}
                  </span>
                </span>
              </li>
            );
          })}
          {n > LIST_MAX ? <li className="del-more">等另外 {n - LIST_MAX} 个</li> : null}
        </ul>
        <p className="del-text">
          删除后将停止物流跟踪，并从日历、运输地图和待办中移除。运单会在「最近删除」保留 <b>30</b> 天，可随时恢复。
        </p>
        {known && known.pieces > 1 ? (
          <p className="del-text">
            {known.orders > 1 ? `这 ${known.orders} 单` : "这一单"}一共 <b>{known.pieces}</b> 件货，会一起从库存里去掉。
            {onOnlyOne ? (
              <button type="button" className="od-link" disabled={busy} onClick={onOnlyOne}>
                只去掉这一件，去「手动出库」
              </button>
            ) : null}
          </p>
        ) : null}
        {note ? <p className="del-text">{note}</p> : null}
        {info === "slow" ? <p className="del-text" role="status">正在查包裹上记没记过税费、转运费…</p> : null}
        {info === "error" ? <p className="del-text">没查到包裹上记没记过税费、转运费。拿不准就先取消，再打开一次。</p> : null}
        {askBill ? <label className="del-bill">
          <input type="checkbox" checked={withBill} disabled={busy} onChange={(e) => setWithBill(e.target.checked)} />
          <span>
            同时删除关联的账单记录
            <small>不勾选则账单保留，标记为「已删除运单」</small>
          </span>
        </label> : null}
        <p className="del-note">关联的 Google 文档只解除关联，不会被删除。</p>
        <div className="confirm-dialog-actions">
          <button ref={cancelRef} type="button" className="btn-secondary btn-sm" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="btn-danger btn-sm"
            disabled={busy || checking}
            aria-busy={busy || checking || undefined}
            onClick={() => onConfirm({ withBill: askBill && withBill })}
          >
            {busy ? "删除中…" : "删除"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}
