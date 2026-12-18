import { useEffect } from "react";

export type ToastMessage = {
  /** Increments per message so the same text twice still restarts the timer. */
  id: number;
  text: string;
  tone: "ok" | "error";
  action?: { label: string; run: () => void };
  /** 显示多久（毫秒）；默认成功 3.5 秒、出错 7 秒。「撤销」删除给 10 秒。 */
  durationMs?: number;
  /** 文字下面的小字（「10 秒内可撤销」）。 */
  hint?: string;
};

/**
 * One result message for the whole board, pinned to the bottom of the screen
 * so it is visible whether the click happened in the list, a detail page or a
 * side panel. Successes fade after 3.5 s, errors after 7 s; hovering does not
 * matter because the close button and the action are always reachable.
 */
export function Toast({
  message,
  onDismiss,
}: {
  message: ToastMessage | null;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(
      onDismiss,
      message.durationMs ?? (message.tone === "error" ? 7000 : 3500),
    );
    return () => window.clearTimeout(timer);
  }, [message, onDismiss]);

  return (
    <div className="toast-region" aria-live="polite" aria-atomic="true">
      {message ? (
        <div className="toast" data-tone={message.tone} key={message.id}>
          <span className="toast-icon" aria-hidden="true">
            {message.tone === "error" ? "!" : "✓"}
          </span>
          <span className="toast-text">
            {message.text}
            {message.hint ? <small className="toast-hint">{message.hint}</small> : null}
          </span>
          {message.action ? (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                message.action?.run();
                onDismiss();
              }}
            >
              {message.action.label}
            </button>
          ) : null}
          <button
            type="button"
            className="toast-close"
            aria-label="关闭提示"
            onClick={onDismiss}
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
