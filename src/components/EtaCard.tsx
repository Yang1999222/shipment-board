import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  dayZh,
  estimateBasis,
  estimateRange,
  estimateText,
  etaKey,
  fetchPackageEta,
  warehouseText,
  restoreSystemEta,
  shanghaiToday,
  usedRatio,
  usedText, phaseFill, phaseRemainText, phaseWidths } from "../lib/etaApi.ts";
import { overdueDays, overdueText } from "../../shared/domain/arrival.ts";
import { patchServerOrderFields } from "../lib/ordersApi.ts";
import type { Shipment } from "../types.ts";

/**
 * 运单详情 · 预计送达（v2.19.0，Stitch「运单详情 · 已手动设定预计日期」）。
 * 大字是页面上用的预计送达：手动设定的优先，标「已手动设定」，下面对照系统估算；
 * 可以手动改日期，或「恢复系统估算」。系统估算按同承运商已签收包裹的用时算。
 */
export function EtaCard({
  shipment,
  parcels = 1,
  onChanged,
  onOpenCalendar,
}: {
  shipment: Shipment;
  /** 这一单有几个包裹：手动定的日期是整单的，几个包裹一起变，要说 */
  parcels?: number;
  onChanged?: () => void | Promise<void>;
  onOpenCalendar?: () => void;
}) {
  const packageId = shipment.serverPackageId || "";
  const qc = useQueryClient();
  // 订单一改（行版本变了）就重读。
  const q = useQuery({
    queryKey: [...etaKey(packageId), shipment.rowVersion ?? 0, shipment.eta, shipment.packageStage],
    queryFn: () => fetchPackageEta(packageId),
    enabled: Boolean(packageId),
    staleTime: 30_000,
  });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [bad, setBad] = useState(false);

  if (!packageId) return null;
  const v = q.data;
  const today = shanghaiToday();
  const canEdit = Boolean(v?.orderId) && !v?.delivered;

  const fail = (text: string) => {
    setMsg(text);
    setBad(true);
  };

  async function after(text: string) {
    setMsg(text);
    setBad(false);
    setEditing(false);
    await qc.invalidateQueries({ queryKey: etaKey(packageId) });
    await onChanged?.();
  }

  async function save() {
    if (!v?.orderId || busy) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft)) {
      fail("请选一个日期");
      return;
    }
    setBusy(true);
    const r = await patchServerOrderFields(v.orderId, {
      expectedDeliveryDate: draft,
      expectedVersion: v.rowVersion ?? undefined,
      reason: "detail_eta_manual",
    }).catch((e: Error): Awaited<ReturnType<typeof patchServerOrderFields>> => ({ ok: false, message: e.message }));
    setBusy(false);
    if (!r.ok) fail(r.conflict === "version_mismatch" ? "订单刚被改过，刷新后再试" : r.message || "保存失败");
    else await after(`预计送达已设为 ${dayZh(draft)}，以后的邮件和同步不会改掉它`);
  }

  async function restore() {
    if (!v?.orderId || busy) return;
    setBusy(true);
    const r = await restoreSystemEta(v.orderId, v.rowVersion);
    setBusy(false);
    if (!r.ok) fail(r.message || "恢复失败");
    else await after("已恢复系统估算");
  }

  const est = v?.estimate || null;
  const shown = v?.eta || (est ? est.likely : null);
  const late = v?.delivered ? 0 : overdueDays(shown, today);
  const toWarehouse = v?.warehouse ? warehouseText(v.warehouse, today) : "";

  return (
    <section className="detail-stitch-eta" aria-labelledby="detail-eta-h">
      <header className="detail-stitch-panel-head">
        <h3 id="detail-eta-h">预计送达</h3>
      </header>
      {q.isLoading ? <p className="field-hint">读取中…</p> : null}
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
      {v ? (
        <div className="eta-body">
          {v.delivered ? (
            <p className="eta-done">已签收，不再估算。</p>
          ) : (
            <>
              <div className="eta-main" data-manual={v.manual || undefined} data-overdue={late || undefined}>
                <div className="eta-date-row">
                  <strong className="eta-date">{shown ? (late ? overdueText(shown, late, !v.eta) : dayZh(shown)) : "还没有预计日期"}</strong>
                  {v.manual ? (
                    <span className="eta-chip" data-kind="manual">
                      <span aria-hidden="true">✎</span> 已手动设定
                    </span>
                  ) : shown ? (
                    <span className="eta-chip">{v.eta ? "系统日期" : "系统估算"}</span>
                  ) : null}
                </div>
                {toWarehouse ? <p className="eta-sub">{toWarehouse}</p> : null}
                {v.manual ? (
                  <p className="eta-sub">
                    系统估算：
                    {est ? estimateText(est) : v.warehouse?.day ? "暂无" : "暂无（已签收的同类包裹不够）"}
                    {v.systemEta && !v.warehouse ? `；邮件 / 导入给的日期 ${dayZh(v.systemEta)}` : ""}
                  </p>
                ) : est && v.eta ? (
                  <p className="eta-sub">
                    系统估算：{estimateText(est)}
                  </p>
                ) : est && est.from !== est.to ? (
                  <p className="eta-sub">范围：{estimateRange(est)}</p>
                ) : !shown ? (
                  <p className="eta-sub">{v.warehouse?.day ? "到手的日子还估不出来；可以手动设定。" : "已签收的同类包裹不够，估不出来；可以手动设定。"}</p>
                ) : null}
              </div>

              {v.phases?.length ? (
                <div className="eta-progress eta-phases">
                  <div className="eta-phase-bar" role="img" aria-label={v.phases.map((p) => `${p.label}${p.status === "done" ? "已完成" : p.status === "current" ? "进行中" : "未开始"}`).join("，")}>
                    {v.phases.map((p, i) => (
                      <span key={p.key} className="eta-phase-seg" data-status={p.status} style={{ flexBasis: `${phaseWidths(v.phases!)[i]}%` }}>
                        <span style={{ width: `${Math.round(phaseFill(p) * 100)}%` }} />
                      </span>
                    ))}
                  </div>
                  <div className="eta-phase-labels">
                    {v.phases.map((p, i) => (
                      <span key={p.key} data-status={p.status} style={{ flexBasis: `${phaseWidths(v.phases!)[i]}%` }}>
                        {p.label}
                      </span>
                    ))}
                  </div>
                  <div className="eta-progress-meta">
                    <span>从第一条物流算起</span>
                    <span className="tabular-nums">{usedText(v.usedDays, est)}</span>
                  </div>
                  <dl className="eta-remain">
                    <dt>剩余时间拆分</dt>
                    {v.phases.map((p) => (
                      <div key={p.key} data-status={p.status}>
                        <dd className="eta-remain-label">{p.label}</dd>
                        <dd className="tabular-nums">{phaseRemainText(p)}</dd>
                      </div>
                    ))}
                  </dl>
                  {est ? <p className="field-hint">依据：{estimateBasis(est)}；各段按物流里的到仓、出库、清关、放行等字样分。</p> : null}
                </div>
              ) : est || v.usedDays != null ? (
                <div className="eta-progress">
                  <div className="eta-bar" aria-hidden="true">
                    <span style={{ width: `${Math.round(usedRatio(v.usedDays, est) * 100)}%` }} data-over={(est && v.usedDays != null && v.usedDays > est.days.p75) || undefined} />
                  </div>
                  <div className="eta-progress-meta">
                    <span>从第一条物流算起</span>
                    <span className="tabular-nums">{usedText(v.usedDays, est)}</span>
                  </div>
                  {est ? <p className="field-hint">依据：{estimateBasis(est)}，从第一条物流到签收的用时。</p> : null}
                </div>
              ) : null}

              {parcels > 1 && (editing || v.manual) ? <p className="field-hint">手动定的日期是整单的：这一单 {parcels} 个包裹，没签收的都用它。</p> : null}
              {editing ? (
                <div className="eta-edit">
                  <input
                    type="date"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    aria-label="手动设定预计送达日期"
                    autoFocus
                  />
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing(false)}>
                    取消
                  </button>
                  <button type="button" className="btn-primary btn-sm" aria-busy={busy || undefined} disabled={busy} onClick={() => void save()}>
                    {busy ? "保存中…" : "保存"}
                  </button>
                </div>
              ) : null}
            </>
          )}
          {msg ? (
            <p className={bad ? "form-msg form-msg-error" : "form-msg"} role={bad ? "alert" : "status"}>
              {msg}
            </p>
          ) : null}
          <div className="eta-links">
            {onOpenCalendar ? (
              <button type="button" className="fwd-link" onClick={onOpenCalendar}>
                在日历中查看
              </button>
            ) : null}
            {canEdit && !editing ? (
              <button
                type="button"
                className="fwd-link"
                onClick={() => {
                  setDraft(v.eta || est?.likely || today);
                  setMsg("");
                  setEditing(true);
                }}
              >
                {v.manual ? "改日期" : "手动设定"}
              </button>
            ) : null}
            {canEdit && v.manual ? (
              <button type="button" className="fwd-link" disabled={busy} onClick={() => void restore()}>
                恢复系统估算
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
