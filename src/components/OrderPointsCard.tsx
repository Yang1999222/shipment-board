import { useState, type FormEvent } from "react";
import { patchServerOrderFields, type ApiOrder } from "../lib/ordersApi.ts";
import {
  isPointsPlatform,
  pointsStatusLabel,
  pointsView,
  pointValue,
  POINTS_STATUS_OPTIONS,
  saveOrderPoints,
  type PointsStatus,
} from "../lib/orderPoints.ts";

/** 去掉千分位、空格；空 → ""。 */
const plain = (v: string) => v.replace(/[,\s]/g, "");

/**
 * 订单详情抽屉 · 金额与积分（v2.17.0，Stitch「订单详情 · 日本亚马逊积分」）。
 * 实付金额走原来的 PATCH（会锁住字段，邮件同步不再覆盖）；积分走 PUT /points。
 */
export function OrderPointsCard({
  order,
  onSaved,
  onEditingChange,
}: {
  order: ApiOrder;
  onSaved: () => void;
  /** 编辑中时抽屉的 Esc 先关表单 */
  onEditingChange?: (on: boolean) => void;
}) {
  const v = pointsView(order);
  const per = pointValue(order.currency);
  const cur = (order.currency || "").toUpperCase();
  const showPoints = v.hasPoints || isPointsPlatform(order.platform);

  const [editing, setEditingState] = useState(false);
  const setEditing = (on: boolean) => {
    setEditingState(on);
    onEditingChange?.(on);
  };
  const [amount, setAmount] = useState("");
  const [used, setUsed] = useState("");
  const [earned, setEarned] = useState("");
  const [status, setStatus] = useState<PointsStatus | "">("");
  const [pre, setPre] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function open() {
    setAmount(order.amount != null && order.amount !== "" ? String(Number(order.amount)) : "");
    setUsed(order.pointsUsed != null ? String(order.pointsUsed) : "");
    setEarned(order.pointsEarned != null ? String(order.pointsEarned) : "");
    setStatus(order.pointsStatus || "");
    setPre(order.preDiscountAmount != null && order.preDiscountAmount !== "" ? String(Number(order.preDiscountAmount)) : "");
    setError("");
    setEditing(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError("");
    const a = plain(amount);
    if (a && !(Number.isFinite(Number(a)) && Number(a) >= 0)) {
      setError("实付金额要是不小于 0 的数字");
      return;
    }
    setSaving(true);
    try {
      const before = order.amount != null && order.amount !== "" ? Number(order.amount) : null;
      const after = a ? Number(a) : null;
      if (before !== after) {
        const r = await patchServerOrderFields(order.id, { amount: a || null, currency: order.currency || null });
        if (!r.ok) {
          setError(r.message || "实付金额没保存上");
          return;
        }
      }
      const r = await saveOrderPoints(order.id, {
        pointsUsed: plain(used),
        pointsEarned: plain(earned),
        pointsStatus: status,
        preDiscountAmount: plain(pre),
      });
      if (!r.ok) {
        setError(r.message || "积分没保存上");
        return;
      }
      setEditing(false);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="od-box opts" aria-labelledby="opts-h">
      <div className="od-box-head">
        <h3 id="opts-h">
          金额与积分
          {showPoints && per ? <small className="opts-rate">1 pt = {cur} 1</small> : null}
        </h3>
        {!editing ? (
          <button type="button" className="opts-edit" onClick={open}>
            编辑金额与积分
          </button>
        ) : null}
      </div>

      <dl className="opts-sum">
        {v.pre ? (
          <div>
            <dt>抵扣前应付（含税及运费）</dt>
            <dd>
              {v.pre}
              {v.preIsEstimate ? <small>（按实付 + 积分推算）</small> : null}
            </dd>
          </div>
        ) : null}
        {showPoints ? (
          <div>
            <dt>使用积分</dt>
            <dd className="opts-pt">{v.usedText || <span className="od-muted">未记录</span>}</dd>
          </div>
        ) : null}
        <div className="opts-paid">
          <dt>实付金额</dt>
          <dd>{v.paid || "—"}</dd>
        </div>
        {showPoints ? (
          <div className="opts-earn">
            <dt>
              本单预计获得 <strong>{v.earned != null ? `${v.earned.toLocaleString("en-US")} pt` : "—"}</strong>
              {v.earned != null || v.status ? (
                <span className="opts-status" data-status={v.status || "none"}>
                  {pointsStatusLabel(v.status)}
                </span>
              ) : null}
            </dt>
            <dd>不抵扣本单实付</dd>
          </div>
        ) : null}
      </dl>
      {v.mismatch ? (
        <p className="opts-warn" role="note">
          实付 + 积分抵扣 和抵扣前应付差 {v.mismatch}，可以核对一下。
        </p>
      ) : null}

      {editing ? (
        <form className="opts-form" onSubmit={(e) => void save(e)} aria-label="编辑金额与积分">
          <label className="opts-field">
            <span>
              实付金额（{cur || "订单币种"}，已扣积分）
              <em>实付金额已包含积分抵扣</em>
            </span>
            <span className="opts-input">
              {cur ? <b>{cur}</b> : null}
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            </span>
          </label>
          <div className="opts-two">
            <label className="opts-field">
              <span>使用积分（选填）</span>
              <span className="opts-input">
                <input inputMode="numeric" value={used} onChange={(e) => setUsed(e.target.value)} />
                <b>pt</b>
              </span>
            </label>
            <label className="opts-field">
              <span>本单获得积分（选填）</span>
              <span className="opts-input">
                <input inputMode="numeric" value={earned} onChange={(e) => setEarned(e.target.value)} />
                <b>pt</b>
              </span>
            </label>
          </div>
          <label className="opts-field">
            <span>到账状态</span>
            <select className="opts-select" value={status} onChange={(e) => setStatus(e.target.value as PointsStatus | "")}>
              {POINTS_STATUS_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <details className="opts-details" open={Boolean(pre) || undefined}>
            <summary>抵扣前应付明细（选填，用于与实付核对）</summary>
            <label className="opts-field">
              <span>抵扣前应付</span>
              <span className="opts-input">
                {cur ? <b>{cur}</b> : null}
                <input inputMode="decimal" value={pre} onChange={(e) => setPre(e.target.value)} />
              </span>
            </label>
          </details>
          {error ? (
            <p className="form-msg form-msg-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="opts-actions">
            <small>积分留空不阻止保存；不自动重算历史订单</small>
            <button type="button" className="btn-ghost btn-sm" disabled={saving} onClick={() => setEditing(false)}>
              取消
            </button>
            <button type="submit" className="btn-primary btn-sm" disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
