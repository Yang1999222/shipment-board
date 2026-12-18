import { useState } from "react";
import { linkServerOrderPackage } from "../lib/ordersApi.ts";
import { ManualTrackingForm } from "./ManualTrackingForm.tsx";

/** Detail-page entry to link a waybill package onto an order. */
export function OrderAddPackagePanel({
  orderId,
  onLinked,
  mode = "first",
}: {
  orderId: string;
  onLinked: (packageId: string) => void | Promise<void>;
  /** first = empty order; another = add a second package on the same order. */
  mode?: "first" | "another";
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [formKey, setFormKey] = useState(0);
  const isAnother = mode === "another";

  return (
    <div className="local-panel">
      <ManualTrackingForm
        key={`${orderId}-${mode}-${formKey}`}
        title={isAnother ? "再加一票运单" : "手动加入运单"}
        hint={
          isAnother
            ? "同一订单可关联多个包裹；提交后会打开新包裹详情。"
            : "此订单还没有包裹；填写运单号后会创建服务端包裹并关联到本单。"
        }
        submitLabel={isAnother ? "再加一票" : "加入运单"}
        busy={busy}
        onSubmit={async ({ trackingNo, carrier }) => {
          setBusy(true);
          setMsg("");
          try {
            const result = await linkServerOrderPackage(orderId, {
              trackingNo,
              carrier: carrier || undefined,
              stage: "in_transit",
            });
            if (!result.ok || !result.package?.id) {
              setMsg(result.message || "加入运单失败");
              return;
            }
            setMsg(result.message || `已加入运单 ${trackingNo}`);
            setFormKey((k) => k + 1);
            await onLinked(result.package.id);
          } catch (err) {
            setMsg(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      />
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
