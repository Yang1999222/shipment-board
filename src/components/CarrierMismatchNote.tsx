import { useState } from "react";
import { carrierMismatch, dismissMismatch, isMismatchDismissed } from "../lib/carrierCheck.ts";
import { refreshServerPackage, setServerPackageTracking } from "../lib/ordersApi.ts";

/**
 * v2.63.0 运单详情「承运商可能填错」: the number's format or check digit belongs
 * to another carrier. One click saves the suggested carrier and syncs; 「忽略」
 * hides it for this package, carrier and number (in this browser).
 */
export function CarrierMismatchNote({
  packageId,
  carrier,
  trackingNo,
  onChanged,
  onNotify,
}: {
  packageId: string | undefined;
  carrier: string;
  trackingNo: string;
  onChanged?: () => void | Promise<void>;
  onNotify?: (text: string, tone?: "ok" | "error") => void;
}) {
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  const suggestion = carrierMismatch(carrier, trackingNo);
  if (!packageId || !suggestion || hidden || isMismatchDismissed(packageId, carrier, trackingNo)) return null;

  async function fix() {
    if (!packageId || !suggestion) return;
    setBusy(true);
    try {
      const saved = await setServerPackageTracking(packageId, { trackingNo, carrier: suggestion.carrier });
      if (!saved.ok) {
        onNotify?.(saved.message || "改承运商失败", "error");
        return;
      }
      const synced = await refreshServerPackage(packageId, { force: true });
      onNotify?.(
        synced.ok
          ? `承运商已改成 ${suggestion.carrier}，并已按它重新查件。`
          : `承运商已改成 ${suggestion.carrier}；查件没成功：${synced.message || "稍后再点立即同步"}`,
        synced.ok ? "ok" : "error",
      );
      setHidden(true);
      await onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="carrier-mismatch" role="status">
      <p>
        <strong>承运商可能填错了</strong>：现在填的是「{carrier}」。{suggestion.reason}
        填错了查件服务会按错的承运商查，一直查不到轨迹。
      </p>
      <div className="carrier-mismatch-actions">
        <button type="button" className="btn-secondary btn-sm" onClick={() => void fix()} disabled={busy}>
          {busy ? "正在改…" : `改成 ${suggestion.carrier} 并同步`}
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={busy}
          onClick={() => {
            dismissMismatch(packageId, carrier, trackingNo);
            setHidden(true);
          }}
        >
          没填错，忽略
        </button>
      </div>
    </div>
  );
}
