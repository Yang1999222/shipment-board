import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import {
  correctServerPackageStage,
  fetchServerOrderDetail,
  linkServerOrderPackage,
  patchServerOrderFields,
  setServerPackageTracking,
  type ApiOrderDetail,
} from "../lib/ordersApi.ts";
import { parseAmountText, parseLooseDay } from "../domain/orderInput.ts";
import { AmountCurrencyInput } from "./AmountCurrencyInput.tsx";
import { CarrierChips } from "./CarrierChips.tsx";
import type { Shipment } from "../types.ts";

const STAGES: [string, string][] = [
  ["pending_ship", "待发货"],
  ["in_transit", "运输中"],
  ["awaiting_pickup", "待取件"],
  ["at_warehouse", "待集运 / 到仓"],
  ["delivered", "已签收"],
  ["cancelled", "已取消"],
  ["unknown", "未知"],
];

type Form = {
  itemName: string;
  platform: string;
  orderNo: string;
  orderedDay: string;
  amount: string;
  currency: string;
  eta: string;
  carrier: string;
  trackingNo: string;
  stage: string;
};

/** Shanghai calendar day of an ISO instant, for <input type="date">. */
function shanghaiDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
}

function trimZeros(v: string | null | undefined) {
  if (!v) return "";
  return v.includes(".") ? v.replace(/(?:\.|(?<![0.]))0+$/, "") : v;
}

function formFrom(detail: ApiOrderDetail, packageId: string | undefined): Form {
  const pkg = detail.packages?.find((p) => p.id === packageId);
  return {
    itemName: detail.items?.[0]?.name || "",
    platform: detail.platform || "",
    orderNo: detail.orderNo || "",
    orderedDay: shanghaiDay(detail.orderedAt),
    amount: trimZeros(detail.amount),
    currency: detail.currency || "",
    eta: (pkg?.expectedDeliveryDate || detail.expectedDeliveryDate || "").slice(0, 10),
    carrier: pkg?.carrier || "",
    trackingNo: pkg?.trackingNo || "",
    stage: pkg?.stage || "pending_ship",
  };
}

/**
 * 详情页「编辑」(v2.5.0): change the order and this package in place. Order
 * fields go through PATCH /api/orders/:id (each changed field is locked so
 * mail and imports no longer overwrite it); 运单号 / 承运商 through the
 * package tracking route; 状态 through correct-stage (audited).
 */
export function ShipmentEditPanel({
  shipment,
  onClose,
  onSaved,
}: {
  shipment: Shipment;
  onClose: () => void;
  onSaved: (message: string) => void | Promise<void>;
}) {
  const orderId = shipment.serverOrderId!;
  const packageId = shipment.serverPackageId;
  const [detail, setDetail] = useState<ApiOrderDetail | null>(null);
  const [base, setBase] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // 去别的页面查点东西再回来（v3.4.0 页面留在后台），填到一半的不能被重新读到的盖掉
  const loadedFor = useRef("");
  useEffect(() => {
    const target = `${orderId}|${packageId ?? ""}`;
    if (loadedFor.current === target) return;
    let cancelled = false;
    fetchServerOrderDetail(orderId)
      .then((d) => {
        if (cancelled) return;
        if (!d) {
          setLoadError("这笔订单已不在台账里。");
          return;
        }
        const f = formFrom(d, packageId);
        loadedFor.current = target;
        setLoadError("");
        setDetail(d);
        setBase(f);
        setForm(f);
      })
      .catch((err) => !cancelled && setLoadError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [orderId, packageId]);

  if (loadError) {
    return (
      <div className="detail-edit" role="alert">
        <p className="form-msg form-msg-error">{loadError}</p>
        <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
          关闭
        </button>
      </div>
    );
  }
  if (!form || !base || !detail) {
    return (
      <div className="detail-edit">
        <p className="field-hint">正在读取订单…</p>
      </div>
    );
  }

  const set = (patch: Partial<Form>) => {
    setError("");
    setForm((f) => (f ? { ...f, ...patch } : f));
  };
  const changed = (k: keyof Form) => form[k].trim() !== base[k].trim();
  const dirty = (Object.keys(form) as (keyof Form)[]).some(changed);
  const amountBad = Boolean(form.amount.trim()) && !parseAmountText(form.amount);

  async function save() {
    if (!form || !base || !detail || saving) return;
    if (!form.itemName.trim()) return setError("商品名称不能为空");
    if (!form.platform.trim()) return setError("购物平台不能为空");
    if (amountBad) return setError(`金额「${form.amount}」看不出是多少，请只写一个数字`);
    if (form.eta.trim() && !parseLooseDay(form.eta)) return setError("预计送达看不懂，请写成 2026-12-10");
    if (changed("trackingNo") && !form.trackingNo.trim() && base.trackingNo) {
      return setError("运单号不能清空；写错了可以直接改成对的");
    }
    setSaving(true);
    setError("");
    const done: string[] = [];
    try {
      // 1. order fields, one PATCH (versioned: someone else's edit in between is a conflict)
      const patch: Parameters<typeof patchServerOrderFields>[1] = {};
      if (changed("itemName")) patch.itemName = form.itemName.trim();
      if (changed("platform")) patch.platform = form.platform.trim();
      if (changed("orderNo")) patch.orderNo = form.orderNo.trim() || null;
      if (changed("orderedDay")) patch.orderedAt = form.orderedDay ? `${form.orderedDay}T00:00:00+08:00` : null;
      if (changed("amount") || changed("currency")) {
        const money = form.amount.trim() ? parseAmountText(form.amount) : null;
        patch.amount = money?.amount ?? null;
        patch.currency = form.currency || money?.currency || null;
      }
      if (changed("eta")) patch.expectedDeliveryDate = form.eta.trim() ? parseLooseDay(form.eta) : null;
      if (Object.keys(patch).length) {
        patch.expectedVersion = detail.rowVersion;
        patch.reason = "detail_edit";
        const r = await patchServerOrderFields(orderId, patch);
        if (!r.ok) {
          throw new Error(
            r.conflict === "version_mismatch" ? "这笔订单刚被别处改过，请关闭后重新打开编辑。" : r.message || "保存订单失败",
          );
        }
        done.push("订单信息");
      }
      // 2. tracking number / carrier
      if (changed("trackingNo") || changed("carrier")) {
        const trackingNo = form.trackingNo.trim();
        if (packageId) {
          const r = await setServerPackageTracking(packageId, { trackingNo, carrier: form.carrier.trim() });
          if (!r.ok) throw new Error(r.message || "保存运单号失败");
        } else if (trackingNo) {
          const r = await linkServerOrderPackage(orderId, { trackingNo, carrier: form.carrier.trim() || undefined });
          if (!r.ok) throw new Error(r.message || "添加运单号失败");
        }
        done.push("运单号");
      }
      // 3. status
      if (changed("stage") && packageId) {
        const r = await correctServerPackageStage(packageId, { toStage: form.stage, reason: "详情页手动修改" });
        if (!r.ok) throw new Error(r.message || "修改状态失败");
        done.push("状态");
      }
      await onSaved(done.length ? `已保存：${done.join("、")}。` : "没有改动。");
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(done.length ? `${done.join("、")}已保存；${msg}` : msg);
      if (done.length) await onSaved(`${done.join("、")}已保存。`);
    } finally {
      setSaving(false);
    }
  }

  const field = (k: keyof Form, label: string, extra: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="field" data-changed={changed(k) || undefined}>
      <span>{label}</span>
      <input value={form[k]} autoComplete="off" onChange={(e) => set({ [k]: e.target.value } as Partial<Form>)} {...extra} />
    </label>
  );

  return (
    <form
      className="detail-edit"
      aria-label="编辑运单"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !saving) onClose();
      }}
    >
      <div className="detail-edit-grid">
        {field("itemName", "商品名称", { autoFocus: true })}
        {field("platform", "购物平台")}
        {field("orderNo", "订单号")}
        {field("orderedDay", "下单日期", { type: "date" })}
        <AmountCurrencyInput
          id="detail-edit-amount"
          amount={form.amount}
          currency={form.currency}
          onChange={(next) => set({ amount: next.amount, currency: next.currency })}
        />
        {field("eta", "预计送达", { type: "date" })}
        {field("carrier", "承运商", { placeholder: "UPS / 顺丰 / 云途…" })}
        {field("trackingNo", "运单号", { className: "mono-track" })}
        <div className="detail-edit-span">
          <CarrierChips value={form.carrier} onPick={(c) => set({ carrier: c })} disabled={saving} />
        </div>
        {packageId ? (
          <label className="field" data-changed={changed("stage") || undefined}>
            <span>状态</span>
            <select value={form.stage} onChange={(e) => set({ stage: e.target.value })}>
              {STAGES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <p className="field-hint">
        改过的字段会锁定：之后的邮件同步和导入不会再改回去（可在「备注、字段锁定与查件运维」里解锁）。改状态会记入操作日志。
      </p>
      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="detail-edit-actions">
        <button type="submit" className="btn-primary btn-sm" disabled={saving || !dirty || amountBad}>
          {saving ? "保存中…" : "保存修改"}
        </button>
        <button type="button" className="btn-ghost btn-sm" disabled={saving} onClick={onClose}>
          取消
        </button>
      </div>
    </form>
  );
}
