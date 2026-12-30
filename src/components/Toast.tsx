import { useEffect, useLayoutEffect, useRef } from "react";
import { barsInView, toastLift } from "../lib/toastLift.ts";

export type ToastMessage = {
  /** Increments per message so the same text twice still restarts the timer. */
  id: number;
  text: string;
  tone: "ok" | "error";
  action?: { label: string; run: () => void };
  /** 顺着这一步再问一句的按钮（「一起标上」），排在 action 前面 */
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
 * On a phone it floats above whatever row of buttons sits at the bottom.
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

  // 底下有按键条就浮在它上面（只有手机宽度的样式用这个数）。提示开着的几秒里，抽屉可能刚打开、
  // 列表可能在滚，所以隔一会儿再量一次。
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = region.current;
    if (!message || !el) return;
    const place = () => {
      const screen = el.getBoundingClientRect().bottom + parseFloat(getComputedStyle(el).bottom);
      el.style.setProperty("--toast-lift", `${toastLift(barsInView(el), el.offsetHeight, screen)}px`);
    };
    place();
    const timer = window.setInterval(place, 200);
    return () => window.clearInterval(timer);
  }, [message]);

  return (
    <div ref={region} className="toast-region" aria-live="polite" aria-atomic="true">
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
