import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { dayZh, daysRange } from "../lib/etaApi.ts";
import {
  CONFIDENCE_LABEL,
  basisLines,
  estimatorKeys,
  fetchEstimate,
  fetchEstimatorDefaults,
  fetchEstimatorOptions,
  histogramBars,
  readEstimatorForm,
  resultRange,
  segmentRange,
  writeEstimatorForm,
  type EstimateForm,
  type EstimateResult,
  type EstimatorDefaults,
} from "../lib/estimatorApi.ts";
import { patchServerOrderFields } from "../lib/ordersApi.ts";
import { createTask } from "../lib/tasksApi.ts";
import type { Shipment } from "../types.ts";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });

const STAGE_LABEL: Record<string, string> = {
  pending_ship: "未发货",
  in_transit: "运输中",
  awaiting_pickup: "待取件",
  at_warehouse: "在转运仓",
  delivered: "已签收",
  cancelled: "已取消",
};

/**
 * v2.21.0 送达估算（Stitch「送达估算」）：选一个订单（或手动填）起运仓、承运商、发货日期，
 * 按已签收的同线路包裹估出送达日期区间，可以写进订单（手动设定）或加一条日历提醒。
 */
export function EstimatorPage({
  apiOnline,
  shipments,
  onOrdersChanged,
  onOpenCalendar,
}: {
  apiOnline: boolean;
  shipments: Shipment[];
  onOrdersChanged?: () => void | Promise<void>;
  onOpenCalendar?: () => void;
}) {
  const ids = useId();
  const [form, setForm] = useState<EstimateForm>(() => readEstimatorForm(today()));
  const [picked, setPicked] = useState<EstimatorDefaults | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const options = useQuery({ queryKey: estimatorKeys.options, queryFn: fetchEstimatorOptions, enabled: apiOnline });
  const result = useQuery({
    queryKey: estimatorKeys.estimate(form),
    queryFn: () => fetchEstimate(form),
    enabled: apiOnline,
    placeholderData: (prev) => prev,
  });

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const seen = new Set<string>();
    const out: Shipment[] = [];
    for (const s of shipments) {
      if (!s.serverPackageId || seen.has(s.serverPackageId) || s.packageStage === "cancelled") continue;
      const hay = [s.name, s.item, s.platform, s.orderId, s.trackingNo].join(" ").toLowerCase();
      if (q && !hay.includes(q)) continue;
      seen.add(s.serverPackageId);
      out.push(s);
      if (out.length >= 8) break;
    }
    return out;
  }, [shipments, search]);

  function update(next: Partial<EstimateForm>) {
    setForm((f) => {
      const merged = { ...f, ...next };
      writeEstimatorForm(merged);
      return merged;
    });
    setMsg("");
  }

  async function pick(s: Shipment) {
    setOpen(false);
    setSearch(`${s.name} · ${s.trackingNo}`);
    setMsg("");
    try {
      const d = await fetchEstimatorDefaults(s.serverPackageId!);
      setPicked(d);
      update({ origin: d.origin || "", carrier: d.carrier || "", domesticCarrier: d.domesticCarrier || "", shipDate: d.shipDate });
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  }

  function unlink() {
    setPicked(null);
    setSearch("");
    setMsg("");
  }

  const r: EstimateResult | undefined = result.data;
  const withValue = (list: { value: string; n: number }[] | undefined, v: string) =>
    v && !list?.some((o) => o.value.toLowerCase() === v.toLowerCase()) ? [{ value: v, n: 0 }, ...(list || [])] : list || [];

  async function writeToOrder() {
    if (!picked?.orderId || !r?.likely) return;
    setBusy(true);
    const res = await patchServerOrderFields(picked.orderId, {
      expectedDeliveryDate: r.likely,
      expectedVersion: picked.rowVersion ?? undefined,
      reason: "delivery_estimator",
    }).catch((e: Error): Awaited<ReturnType<typeof patchServerOrderFields>> => ({ ok: false, message: e.message }));
    setBusy(false);
    if (!res.ok) {
      setMsg(res.conflict === "version_mismatch" ? "订单刚被改过，重新选一下这个订单再写" : res.message || "写入失败");
      return;
    }
    setPicked({ ...picked, rowVersion: (picked.rowVersion ?? 0) + 1 });
    setMsg(`已把预计送达 ${dayZh(r.likely)} 写入「${picked.label}」（算手动设定，以后的邮件和同步不会改掉它）`);
    await onOrdersChanged?.();
  }

  async function addToCalendar() {
    if (!r?.likely) return;
    setBusy(true);
    const what = picked?.label || [form.origin, form.carrier].filter(Boolean).join(" · ") || "包裹";
    const res = await createTask({
      title: `预计送达 · ${what}（估算 ${resultRange(r)}）`,
      type: "reminder",
      dueAt: `${r.likely}T09:00:00+08:00`,
      objectType: picked ? "package" : undefined,
      objectId: picked?.packageId,
    });
    setBusy(false);
    setMsg(res.ok ? `已在日历 ${dayZh(r.likely)} 加了一条提醒` : res.message || "加入日历失败");
  }

  const bars = r ? histogramBars(r) : [];
  const maxCount = Math.max(1, ...bars.map((b) => b.count));
  const totalLabel = r?.total ? daysRange(r.total) : "";

  if (!apiOnline) return <p className="empty">服务端离线，送达估算要用服务端的历史记录。</p>;

  return (
    <div className="est-page">
      <section className="est-form" aria-label="估算条件">
        <div className="est-pick">
          <div className="est-pick-head">
            <label htmlFor={`${ids}-q`}>关联订单</label>
            <button type="button" className="fwd-link" onClick={unlink} disabled={!picked && !search}>
              不关联，手动输入
            </button>
          </div>
          <div className="est-pick-box">
            <input
              id={`${ids}-q`}
              type="search"
              role="combobox"
              aria-expanded={open}
              aria-controls={`${ids}-list`}
              autoComplete="off"
              placeholder="搜索商品名、单号或平台，选择要估算的订单"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setTimeout(() => setOpen(false), 150)}
            />
            {open && matches.length ? (
              <ul id={`${ids}-list`} role="listbox" className="est-pick-list">
                {matches.map((s) => (
                  <li key={s.serverPackageId} role="option" aria-selected={picked?.packageId === s.serverPackageId}>
                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => void pick(s)}>
                      <strong>{s.name}</strong>
                      <span className="mono">{s.trackingNo}</span>
                      <span className="field-hint">{STAGE_LABEL[s.packageStage || ""] || s.packageStage || ""}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          {picked ? (
            <p className="field-hint">
              已关联：{picked.label}
              {picked.delivered ? "（已签收，只能看估算，不用写入）" : ""}
            </p>
          ) : null}
        </div>

        <div className="est-fields">
          <label>
            <span>起运仓</span>
            <select value={form.origin} onChange={(e) => update({ origin: e.target.value })}>
              <option value="">不限</option>
              {withValue(options.data?.origins, form.origin).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.value}
                  {o.n ? `（${o.n} 票）` : "（没有记录）"}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>国际段承运商</span>
            <select value={form.carrier} onChange={(e) => update({ carrier: e.target.value })}>
              <option value="">不限</option>
              {withValue(options.data?.carriers, form.carrier).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.value}
                  {o.n ? `（${o.n} 票）` : "（没有记录）"}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>发货日期</span>
            <input type="date" value={form.shipDate} onChange={(e) => update({ shipDate: e.target.value || today() })} />
          </label>
          <label>
            <span>国内段承运商（可选）</span>
            <select value={form.domesticCarrier} onChange={(e) => update({ domesticCarrier: e.target.value })}>
              <option value="">暂不指定</option>
              {withValue(options.data?.domesticCarriers, form.domesticCarrier).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.value}
                  {o.n ? `（${o.n} 票）` : "（没有记录）"}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {result.error ? <p className="form-msg form-msg-error">{(result.error as Error).message}</p> : null}

      <div className="est-split">
        <section className="est-panel" aria-labelledby={`${ids}-seg`}>
          <header className="est-panel-head">
            <h2 id={`${ids}-seg`}>各段历史时效拆解</h2>
            <span className="field-hint">
              {r ? (r.basis.windowDays ? `统计范围：近 ${r.basis.windowDays} 天` : "统计范围：全部") : ""}
            </span>
          </header>
          <table className="est-table">
            <thead>
              <tr>
                <th scope="col">运输段</th>
                <th scope="col">通常耗时</th>
                <th scope="col" className="num">
                  历史样本
                </th>
              </tr>
            </thead>
            <tbody>
              {(r?.segments || []).map((s) => (
                <tr key={s.key} data-empty={!s.stats || undefined}>
                  <th scope="row">{s.label}</th>
                  <td className="tabular-nums">{segmentRange(s.stats)}</td>
                  <td className="num tabular-nums">{s.n ? `${s.n} 票` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <footer className="est-panel-foot">
            <span className="field-hint">各段按物流里的到仓、出库、清关、放行、派送等字样分，认不出的段不算（「—」）。</span>
            {totalLabel ? <strong className="tabular-nums">全程 {totalLabel}</strong> : null}
          </footer>
        </section>

        <section className="est-panel est-result" aria-labelledby={`${ids}-res`}>
          <div className="est-result-head">
            <h2 id={`${ids}-res`}>预计送达日期区间</h2>
            {r?.confidence ? (
              <span className="est-conf" data-level={r.confidence}>
                {CONFIDENCE_LABEL[r.confidence]}
              </span>
            ) : null}
          </div>
          {r?.total ? (
            <>
              <p className="est-range tabular-nums">{resultRange(r)}</p>
              <p className="est-likely tabular-nums">
                <span>最可能 {dayZh(r.likely)}</span> · 全程约 {totalLabel}
              </p>
            </>
          ) : (
            <p className="est-range est-range-empty">{result.isLoading ? "计算中…" : "暂时估不出来"}</p>
          )}
          {r ? (
            <ul className="est-basis">
              {basisLines(r).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          ) : null}
          {msg ? (
            <p className="form-msg" role="status">
              {msg}
              {onOpenCalendar && msg.startsWith("已在日历") ? (
                <>
                  {" "}
                  <button type="button" className="fwd-link" onClick={onOpenCalendar}>
                    去日历看看
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          <div className="est-actions">
            <button type="button" className="btn-secondary" disabled={!r?.likely || busy} onClick={() => void addToCalendar()}>
              加入日历
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={!r?.likely || busy || !picked?.orderId || picked.delivered}
              title={!picked?.orderId ? "先在上面选一个订单" : undefined}
              onClick={() => void writeToOrder()}
            >
              写入该订单
            </button>
          </div>
        </section>
      </div>

      {bars.length ? (
        <section className="est-panel" aria-labelledby={`${ids}-dist`}>
          <header className="est-panel-head">
            <h2 id={`${ids}-dist`}>
              同线路全程时效分布（{r!.basis.windowDays ? `近 ${r!.basis.windowDays} 天` : "全部"} · {r!.basis.n} 票）
            </h2>
            <span className="est-legend">
              <span>
                <i className="est-legend-range" aria-hidden="true" />
                估算区间（{totalLabel}）
              </span>
              <span>
                <i className="est-legend-likely" aria-hidden="true" />
                最可能天数（{r!.total?.p50} 天）
              </span>
            </span>
          </header>
          <div className="est-hist" role="img" aria-label={`全程天数分布：${bars.filter((b) => b.count).map((b) => `${b.days} 天 ${b.count} 票`).join("，")}`}>
            {bars.map((b) => (
              <div key={b.days} className="est-hist-col" data-range={b.inRange || undefined} data-likely={b.likely || undefined}>
                <span className="est-hist-count">{b.count || ""}</span>
                <span className="est-hist-bar" style={{ height: `${Math.round((b.count / maxCount) * 100)}%` }} />
                <span className="est-hist-day">{b.days} 天</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
