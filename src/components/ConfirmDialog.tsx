import { useEffect, useRef, type ReactNode } from "react";

/**
 * 确认框（v2.2.0，设计稿「确认重刷全部轨迹？」）。Esc / 点遮罩 = 取消，
 * 打开时焦点在「取消」上，免得回车直接执行。
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = "取消",
  onConfirm,
  onCancel,
  tone,
}: {
  /** v2.31.0 "danger"：红色按钮、垃圾桶图标（永久删除）。 */
  tone?: "danger";
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="confirm-backdrop" onClick={onCancel}>
      <div
        className="confirm-dialog"
        data-tone={tone}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="confirm-dialog-body">
          <span className="confirm-dialog-icon" aria-hidden="true">
            {tone === "danger" ? "!" : "↻"}
          </span>
          <div>
            <h3 id="confirm-dialog-title">{title}</h3>
            <div className="confirm-dialog-text">{children}</div>
          </div>
        </div>
        <div className="confirm-dialog-actions">
          <button ref={cancelRef} type="button" className="btn-secondary btn-sm" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={tone === "danger" ? "btn-danger btn-sm" : "btn-primary btn-sm"} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
