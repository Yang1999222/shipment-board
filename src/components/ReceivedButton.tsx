/**
 * 「已签收」按键：主界面的卡片、清单、物流动态检测、我的转运、运单详情都是这一个，叫法、样子、撤销都一样
 * （用户 2026-12-29 要的「每个包裹中加入已签收按键」）。规则在 lib/received.ts，点了以后做什么在 app/useOrderActions.ts。
 */
import { canReceive, parcelName } from "../lib/received.ts";
import type { Shipment } from "../types.ts";

/** 各页面照样往下传的 */
export type Receive = {
  onReceived?: (shipment: Shipment) => void | Promise<void>;
  /** 正在标的（pageId），标着的时候转圈、不能再点 */
  busyKeys?: ReadonlySet<string>;
};

export function ReceivedButton({ shipment: s, receive, className }: { shipment: Shipment; receive: Receive | undefined; className?: string }) {
  if (!receive?.onReceived || !canReceive(s)) return null;
  const busy = receive.busyKeys?.has(s.pageId || s.id) ?? false;
  const total = s.packageTotal ?? 1;
  return (
    <button
      type="button"
      className={`btn-complete btn-received${className ? ` ${className}` : ""}`}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={`已签收：${parcelName(s)}`}
      title={`东西到你手里了，点它；转运仓收到的不算。${total > 1 ? `这一单有 ${total} 个包裹，只标这一个（第 ${s.packageNo} 个）。` : ""}点错了能撤销`}
      onClick={(e) => {
        // 有的放在整行都能点的地方
        e.stopPropagation();
        void receive.onReceived?.(s);
      }}
    >
      {busy ? <span className="btn-spinner" aria-hidden="true" /> : "已签收"}
    </button>
  );
}
