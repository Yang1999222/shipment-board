import { useEffect } from "react";

export type ToastMessage = {
  /** Increments per message so the same text twice still restarts the timer. */
  id: number;
  text: string;
  tone: "ok" | "error";
  action?: { label: string; run: () => void };
  /** 顺着这一步再问一句的按钮（「一起标完成」），排在 action 前面 */
  also?: { label: string; run: () => void };
  /** 显示多久（毫秒）；默认成功 3.5 秒、出错 7 秒。「撤销」删除给 10 秒。 */
  durationMs?: number;
  /** 文字下面的小字（「10 秒内可撤销」）。 */
  hint?: string;
};

/** 能带「撤销」按钮的提示；tone 不写就是成功 */
export type Notify = (text: string, tone?: ToastMessage["tone"], action?: ToastMessage["action"], extra?: ToastExtra) => void;
export type ToastExtra = Pick<ToastMessage, "durationMs" | "hint" | "also">;

/** 「撤销」按钮：10 秒内能点回来 */
export const undoToast = (run: () => void): [ToastMessage["action"], ToastExtra] => [{ label: "撤销", run }, { durationMs: 10_000, hint: "10 秒内可撤销" }];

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
          {[message.also, message.action].map((a) =>
            a ? (
              <button
                key={a.label}
                type="button"
                className="toast-action"
                onClick={() => {
                  a.run();
                  onDismiss();
                }}
              >
                {a.label}
              </button>
            ) : null,
          )}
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
