import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { fetchServerOrderDetail, type ApiOrder } from "../lib/ordersApi.ts";
import { changedIn, editProblem, formFrom, saveEdit, stepsOf, type EditForm, type EditState } from "../lib/shipmentEdit.ts";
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

/**
 * 详情页「编辑」(v2.5.0): change the order and this package in place. Order
 * fields go through PATCH /api/orders/:id (each changed field is locked so
 * mail and imports no longer overwrite it); 运单号 / 承运商 through the
 * package tracking route; 状态 through correct-stage (audited).
 * 怎么存、没全存上怎么办在 lib/shipmentEdit.ts。
 */
export function ShipmentEditPanel({
  shipment,
  onClose,
  onSaved,
  onFailed,
}: {
  shipment: Shipment;
  /** note = 关掉以后要说的一句 */
  onClose: (note?: string) => void;
  /** 都存进去了。order = 服务端带回来的整单；没有的要重新读。框由外面关，不等重读。 */
  onSaved: (message: string, order?: ApiOrder) => void;
  /** 没全存上，框留着。partly = 有一部分已经存了 */
  onFailed?: (message: string, partly: boolean) => void;
}) {
  const orderId = shipment.serverOrderId!;
  const packageId = shipment.serverPackageId;
  const [state, setState] = useState<EditState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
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
        setState({ form: f, base: f, rowVersion: d.rowVersion });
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
        <button type="button" className="btn-ghost btn-sm" onClick={() => onClose()}>
          关闭
        </button>
      </div>
    );
  }
  if (!state) {
    return (
      <div className="detail-edit">
        <p className="field-hint">正在读取订单…</p>
      </div>
    );
  }

  const { form, base } = state;
  const set = (patch: Partial<EditForm>) => {
    setError("");
    setState((s) => (s ? { ...s, form: { ...s.form, ...patch } } : s));
  };
  const changed = (k: keyof EditForm) => changedIn(form, base, k);

  async function save() {
    if (!state || busy.current) return;
    if (!stepsOf(form, base).length) return onClose("没有改动。");
    const problem = editProblem(form, base);
    if (problem) return setError(problem);
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const r = await saveEdit({ orderId, packageId }, state);
      if (r.ok) return onSaved(r.text, r.order);
      setState(r.state);
      setError(r.text);
      onFailed?.(r.text, r.saved);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const field = (k: keyof EditForm, label: string, extra: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="field" data-changed={changed(k) || undefined}>
      <span>{label}</span>
      <input value={form[k]} autoComplete="off" onChange={(e) => set({ [k]: e.target.value } as Partial<EditForm>)} {...extra} />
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
      <div className="detail-edit-grid" inert={saving}>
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
        <button type="submit" className="btn-primary btn-sm" disabled={saving}>
          {saving ? "保存中…" : "保存修改"}
        </button>
        <button type="button" className="btn-ghost btn-sm" disabled={saving} onClick={() => onClose()}>
          取消
        </button>
      </div>
    </form>
  );
}
