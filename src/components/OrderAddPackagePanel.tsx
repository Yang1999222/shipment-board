import { useState } from "react";
import { linkServerOrderPackage } from "../lib/ordersApi.ts";
import { ManualTrackingForm } from "./ManualTrackingForm.tsx";

/** 还没有包裹的单：填单号加上第一个。再加的在「包裹和商品」（OrderParcelsCard）。 */
export function OrderAddPackagePanel({
  orderId,
  onLinked,
}: {
  orderId: string;
  onLinked: (packageId: string) => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [formKey, setFormKey] = useState(0);

  return (
    <div className="local-panel">
      <ManualTrackingForm
        key={`${orderId}-${formKey}`}
        title="手动加入运单"
        hint="这一单还没有包裹，填上运单号就加进来。有几个包裹的，在上面「包裹和商品」里加。"
        submitLabel="加入运单"
        busy={busy}
        said={
          said ? (
            <p className={`form-msg ${said.bad ? "form-msg-error" : "form-msg-ok"}`} role={said.bad ? "alert" : "status"}>
              {said.text}
            </p>
          ) : null
        }
        onSubmit={async ({ trackingNo, carrier }) => {
          setBusy(true);
          setSaid(null);
          try {
            const result = await linkServerOrderPackage(orderId, {
              trackingNo,
              carrier: carrier || undefined,
              stage: "in_transit",
            });
            if (!result.ok || !result.package?.id) {
              setSaid({ text: result.message || "加入运单失败", bad: true });
              return;
            }
            setSaid({ text: result.message || `已加入运单 ${trackingNo}` });
            setFormKey((k) => k + 1);
            await onLinked(result.package.id);
          } catch (err) {
            setSaid({ text: err instanceof Error ? err.message : String(err), bad: true });
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
