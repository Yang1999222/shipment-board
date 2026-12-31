import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  buildPreview,
  previewText,
  shortDay,
  type ParcelDeadline,
  type PreviewParcel,
} from "../domain/consolidationPreview.ts";
import { BOXES_KEY, createBox } from "../lib/boxesApi.ts";
import { todayBeijing } from "../lib/costText.ts";
import { checkTrackingNo } from "../lib/legsApi.ts";
import { PARCELS_KEY } from "../lib/parcelsApi.ts";
import { parseCostAmount } from "../../shared/domain/costs.ts";
import { BoxNumberFields } from "./BoxList.tsx";
import { CurrencySelect } from "./CostForm.tsx";
import type { Notify } from "./Toast.tsx";
import {
  FORWARDER_TABS,
  FORWARDING_KEY,
  INBOUND_KEY,
  fetchInbound,
  saveInbound,
  stageOf,
  type PackageForwarding,
  type PackageInbound,
} from "../lib/forwardingApi.ts";
import { shippingConflicts } from "../domain/shippingTags.ts";
import { fetchMainThumbs, imageUrl, MAIN_THUMBS_KEY, thumbOf } from "../lib/imagesApi.ts";
import { currencySymbol, warehouseFor, type Warehouse } from "../lib/warehousesApi.ts";
import { estimateConsolidation, rateText } from "../domain/shippingRate.ts";
import type { Shipment } from "../types.ts";
import { useNow } from "../lib/useNow.ts";

type Row = { s: Shipment; f: PackageForwarding };

function shDayOf(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * 合箱（v2.35.0 的合箱预览，v3 起真的合）：核对同一家转运商、同一个仓库、都已入仓、至少 2 票，
 * 看重量合计、最早免费期截止日和运费试算；填下一段单号和转运费后合箱，单号没有可以之后再填。
 * 不替用户向转运商下单。重量和入仓日期可以在这里补。
 */
export function ConsolidationPreviewPanel({
  rows,
  warehouses,
  apiOnline,
  onBack,
  onRemove,
  onOpenWarehouse,
  onBoxed,
  notify,
}: {
  rows: Row[];
  warehouses: Warehouse[] | undefined;
  apiOnline: boolean;
  /** 返回列表（筛选和勾选都保留）。 */
  onBack: () => void;
  /** 从这次预览里去掉（也取消勾选）。 */
  onRemove: (shipmentId: string) => void;
  /** v2.50.0 去「转运仓库」编辑这个仓的计费规则 */
  onOpenWarehouse?: (warehouseId: string) => void;
  /** 合好了：重读订单，回列表 */
  onBoxed: () => Promise<unknown> | void;
  notify?: Notify;
}) {
  const qc = useQueryClient();
  const nowMs = useNow();
  const [no, setNo] = useState("");
  const [carrier, setCarrier] = useState("");
  const [fee, setFee] = useState("");
  const [feeCurrency, setFeeCurrency] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  /** 哪一格没存上、为什么：写在那一格下面 */
  const [bad, setBad] = useState<Record<string, string>>({});
  const setBadAt = (at: string, why = "") => setBad((old) => ({ ...old, [at]: why }));

  const pkgIds = useMemo(() => rows.map((r) => r.s.serverPackageId).filter((x): x is string => Boolean(x)).sort(), [rows]);
  const inbound = useQuery({
    queryKey: [...INBOUND_KEY, pkgIds.join(",")],
    queryFn: () => fetchInbound(pkgIds),
    enabled: apiOnline && pkgIds.length > 0,
  });
  const orderIds = useMemo(() => [...new Set(rows.map((r) => r.s.serverOrderId).filter((x): x is string => Boolean(x)))].sort(), [rows]);
  const thumbs = useQuery({
    queryKey: [...MAIN_THUMBS_KEY, orderIds.join(",")],
    queryFn: () => fetchMainThumbs(orderIds),
    enabled: apiOnline && orderIds.length > 0,
    staleTime: 60_000,
  });

  const info = (r: Row): PackageInbound | undefined => (r.s.serverPackageId ? inbound.data?.[r.s.serverPackageId] : undefined);

  const parcels: PreviewParcel[] = rows.map((r) => {
    const w = warehouseFor(r.f.warehouse, warehouses);
    const i = info(r);
    return {
      id: r.s.id,
      forwarder: r.f.forwarder,
      forwarderName: FORWARDER_TABS.find((t) => t.id === r.f.forwarder)?.name || "其他 / 待识别",
      warehouse: w ? { id: w.id, code: w.code, name: w.name, freeDays: w.freeDays } : null,
      warehouseText: r.f.warehouse,
      atWarehouse: stageOf(r.s) === "at_warehouse",
      weightKg: i?.weightKg ?? null,
      inboundAt: i?.inboundAt ?? null,
    };
  });
  const p = buildPreview(parcels, nowMs);
  // v2.50.0 运费试算：用这一箱所在仓库（第一票对上的仓库）的计费规则
  const boxWarehouse = rows[0] ? warehouseFor(rows[0].f.warehouse, warehouses) : null;
  const rate = boxWarehouse?.rate ?? null;
  const est = rate ? estimateConsolidation(rate, parcels.map((x) => x.weightKg)) : null;
  const sym = rate ? currencySymbol(rate.currency) : "";
  const money = (n: number) => `${sym}${Number.isInteger(n) ? n : n.toFixed(2)}`;
  // v2.44.0 转运标签冲突（液体 + 带电 …）：只提示，不拦
  const conflicts = shippingConflicts(rows.map((r) => (r.s.tags || []).map((t) => t.preset)));
  const issuesOf = (id: string) => p.issues.filter((x) => x.id === id).map((x) => x.reason);

  async function save(r: Row, patch: { weightKg?: string | null; inboundAt?: string | null }) {
    if (!r.s.serverPackageId) return;
    const [cell, what] = patch.weightKg !== undefined ? (["weight", "重量"] as const) : (["date", "入仓日期"] as const);
    const at = `${r.s.id}:${cell}`;
    setBadAt(at);
    const res = await saveInbound(r.s.serverPackageId, patch);
    const name = r.s.item || r.s.name || "这一票";
    if (!res.ok) return setBadAt(at, `没存上：${res.message || "再试一次"}`);
    notify?.(`「${name}」的${what}已保存`);
    await Promise.all([qc.invalidateQueries({ queryKey: INBOUND_KEY }), qc.invalidateQueries({ queryKey: PARCELS_KEY })]);
  }

  const currency = feeCurrency || rate?.currency || "CNY";

  async function confirm() {
    if (!p.ok || saving) return;
    setErr("");
    const n = no.trim() ? checkTrackingNo(no) : null;
    if (n?.error) return setErr(n.error);
    const a = fee.trim() ? parseCostAmount(fee) : null;
    if (a && "error" in a) return setErr(`转运费：${a.error}`);
    setSaving(true);
    try {
      const made = await createBox({
        packageIds: pkgIds,
        trackingNo: n?.value ?? "",
        carrier: carrier.trim(),
        note: note.trim(),
        fee: a && "value" in a ? { amount: a.value, currency, paidDay: todayBeijing() } : null,
      });
      await Promise.all([qc.invalidateQueries({ queryKey: BOXES_KEY }), qc.invalidateQueries({ queryKey: FORWARDING_KEY })]);
      notify?.(made.status === "shipped" ? `已合箱 ${pkgIds.length} 票，开始按 ${n!.value} 查件` : `已合箱 ${pkgIds.length} 票，拿到单号后在「合好的箱子」里填`);
      await onBoxed();
    } catch (e) {
      setErr((e as Error).message);
      setSaving(false);
    }
  }

  async function copy() {
    const text = previewText(
      rows.map((r, i) => ({
        name: r.s.item || r.s.name || "（未命名商品）",
        trackingNo: r.s.trackingNo || null,
        weightKg: parcels[i]!.weightKg,
        deadline: p.deadlines[r.s.id] ?? null,
      })),
      p,
    ) + (est ? `\n运费试算（按「${boxWarehouse?.name}」的计费规则）：合箱约 ${money(est.combined)}，分开寄约 ${money(est.separate)}${est.missing ? `；${est.missing} 票没重量没算进去` : ""}` : "");
    try {
      await navigator.clipboard.writeText(text);
      notify?.("已复制合箱清单");
    } catch {
      setErr("复制失败：浏览器不让写剪贴板");
    }
  }

  return (
    <section className="cpv" aria-label="合箱">
      <div className="cpv-sum">
        <div className="cpv-card">
          <span>转运商与仓库</span>
          <strong>{p.head ? `${p.head.forwarderName} · ${p.head.warehouseName}` : "—"}</strong>
          <small className="mono">{p.head?.warehouseCode || (p.head ? "仓库没在「转运仓库」里登记" : "")}</small>
        </div>
        <div className="cpv-card">
          <span>合箱包裹数</span>
          <strong>{p.count} 票</strong>
          <small>{p.ok ? "同仓已入仓" : "见下方说明"}</small>
        </div>
        <div className="cpv-card">
          <span>重量合计</span>
          <strong className="mono">{p.weightKg.toFixed(2)} kg</strong>
          <small>{p.weightMissing ? `${p.weightMissing} 票没填重量` : "按入仓称重累计"}</small>
        </div>
        <div className="cpv-card" data-tone={p.earliest && p.earliest.daysLeft <= 3 ? "warn" : undefined}>
          <span>最早免费期截止</span>
          <strong className="mono">{p.earliest ? shortDay(p.earliest.day) : "—"}</strong>
          <small>{p.earliest ? leftText(p.earliest) : "缺入仓日期或仓库的免费天数"}</small>
        </div>
      </div>

      <div className="cpv-fee" role="group" aria-label="运费试算" data-state={est ? (est.saving < 0 ? "dearer" : "ok") : rate ? "noweight" : "norate"}>
        <span className="cpv-fee-title">运费试算</span>
        {est ? (
          <>
            <span className="cpv-fee-main">
              合箱约 <strong className="mono">{money(est.combined)}</strong>
              <small>
                （计费 {est.chargeKg} kg 运费 {money(est.freight)}
                {est.serviceFee > 0 ? ` + 合箱服务费 ${money(est.serviceFee)}` : ""}）
              </small>
            </span>
            <span className="cpv-fee-main">
              分开寄约 <strong className="mono">{money(est.separate)}</strong>
            </span>
            <span className="cpv-fee-save" data-tone={est.saving < 0 ? "warn" : "ok"}>
              {est.saving > 0 ? `合箱省 ${money(est.saving)}` : est.saving < 0 ? `合箱反而贵 ${money(-est.saving)}` : "合不合箱一样"}
            </span>
            <small className="cpv-fee-note">
              {est.missing ? `${est.missing} 票没填重量，没算进去（在下面补上重量）。` : ""}
              按「{boxWarehouse?.name}」的规则：{rateText(rate!, currencySymbol)}。只是估算，没算体积重和附加费，以转运商账单为准。
            </small>
          </>
        ) : rate ? (
          <small className="cpv-fee-note">在下面补上入仓重量就能试算运费（规则：{rateText(rate, currencySymbol)}）。</small>
        ) : (
          <small className="cpv-fee-note">
            {boxWarehouse ? `「${boxWarehouse.name}」还没设计费规则。` : "这批包裹的仓库没在「转运仓库」里登记，算不了运费。"}
            {boxWarehouse && onOpenWarehouse ? (
              <>
                {" "}
                <button type="button" className="fwd-link" onClick={() => onOpenWarehouse(boxWarehouse.id)}>
                  去填首重 / 续重价格 →
                </button>
              </>
            ) : (
              " 在「转运仓库」编辑仓库时填首重 / 续重价格。"
            )}
          </small>
        )}
      </div>

      <div className="cpv-list">
        <header className="cpv-list-head">
          <h2>待合箱包裹明细</h2>
          <span className="cpv-guard" data-ok={p.ok || undefined} role="status">
            {p.guard}
          </span>
        </header>
        {conflicts.map((c) => (
          <p key={c} className="cpv-conflict" role="alert">
            ⚠ {c}
          </p>
        ))}
        <div className="cpv-table-wrap">
          <table className="fwd-table cpv-table">
            <thead>
              <tr>
                <th>商品</th>
                <th>国际段单号</th>
                <th>所在仓库</th>
                <th>入仓重量</th>
                <th>入仓日期 / 免费期截止</th>
                <th className="cpv-act">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, idx) => {
                const name = r.s.item || r.s.name || "（未命名商品）";
                const thumbId = thumbOf(r.s, thumbs.data);
                const par = parcels[idx]!;
                const i = info(r);
                const issues = issuesOf(r.s.id);
                const d = p.deadlines[r.s.id] ?? null;
                return (
                  <tr key={r.s.id} data-issue={issues.length ? "true" : undefined}>
                    <td data-label="商品">
                      <div className="fwd-item">
                        {thumbId ? (
                          <img className="fwd-thumb" src={imageUrl(thumbId, "thumb")} alt="" loading="lazy" />
                        ) : (
                          <span className="fwd-thumb" aria-hidden="true">
                            {[...name][0]}
                          </span>
                        )}
                        <span className="fwd-cell2">
                          <strong title={name}>{name}</strong>
                          <small>{r.s.platform || "—"}</small>
                          {issues.length ? <small className="cpv-issue">⚠ {issues.join("；")}</small> : null}
                        </span>
                      </div>
                    </td>
                    <td data-label="国际段单号" className="mono">
                      {r.s.trackingNo || "—"}
                    </td>
                    <td data-label="所在仓库">
                      {par.forwarderName} · {par.warehouse?.name || r.f.warehouse || "未记仓库"}
                    </td>
                    <td data-label="入仓重量">
                      <WeightInput
                        key={`${r.s.id}:${i?.weightKg ?? ""}`}
                        value={i?.weightKg ?? null}
                        disabled={!apiOnline || !inbound.data}
                        label={`${name} 的入仓重量（kg）`}
                        bad={bad[`${r.s.id}:weight`]}
                        onEdit={() => setBadAt(`${r.s.id}:weight`)}
                        onSave={(v) => void save(r, { weightKg: v })}
                      />
                    </td>
                    <td data-label="入仓日期 / 免费期截止">
                      <div className="cpv-date">
                        <input
                          key={`${r.s.id}:${i?.inboundAt ?? ""}`}
                          type="date"
                          aria-label={`${name} 的入仓日期`}
                          aria-invalid={bad[`${r.s.id}:date`] ? true : undefined}
                          defaultValue={i?.inboundAt ? shDayOf(i.inboundAt) : ""}
                          max={new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10)}
                          disabled={!apiOnline || !inbound.data}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v) void save(r, { inboundAt: `${v}T12:00:00+08:00` });
                          }}
                        />
                        {i?.inboundFrom === "events" ? <small className="cpv-src">按轨迹</small> : null}
                        {i?.inboundFrom === "manual" ? (
                          <button type="button" className="fwd-link cpv-src" title="清掉手填的日期，改回按轨迹算" onClick={() => void save(r, { inboundAt: null })}>
                            改回按轨迹
                          </button>
                        ) : null}
                      </div>
                      {bad[`${r.s.id}:date`] ? (
                        <span className="cpv-bad" role="alert">
                          {bad[`${r.s.id}:date`]}
                        </span>
                      ) : null}
                      <span className="cpv-deadline" data-tone={d ? (d.daysLeft < 0 ? "over" : d.daysLeft <= 3 ? "warn" : "ok") : undefined}>
                        {d ? `${shortDay(d.day)}（${leftText(d)}）` : !par.warehouse ? "「转运仓库」里没有这个仓，算不出免费期" : "缺入仓日期"}
                      </span>
                    </td>
                    <td className="cpv-act">
                      <button type="button" className="btn-ghost btn-sm" onClick={() => onRemove(r.s.id)}>
                        移除
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!rows.length ? (
                <tr>
                  <td colSpan={6} className="fwd-empty">
                    没有包裹了。返回列表勾选同一仓库、已入仓的包裹。
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="cpv-list cpv-next">
        <header className="cpv-list-head">
          <h2>下一段单号和转运费</h2>
          <span className="field-hint">都可以先空着，之后在「合好的箱子」里补</span>
        </header>
        <div className="cpv-next-fields">
          <BoxNumberFields id="new" no={no} carrier={carrier} busy={saving} onNo={setNo} onCarrier={setCarrier} />
          <label>
            <span>转运费</span>
            <span className="cost-amount">
              <input
                inputMode="decimal"
                value={fee}
                disabled={saving}
                placeholder={est ? `试算约 ${est.combined}` : "整箱付了多少"}
                onChange={(e) => setFee(e.target.value)}
              />
              <CurrencySelect value={currency} onChange={setFeeCurrency} disabled={saving} />
            </span>
          </label>
          <label>
            <span>备注</span>
            <input value={note} maxLength={200} disabled={saving} placeholder="可不填" onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
      </div>
      {err ? (
        <p className="form-msg form-msg-error" role="alert">
          {err}
        </p>
      ) : null}

      <footer className="cpv-foot">
        <button type="button" className="btn-ghost" onClick={onBack}>
          ← 返回（保留筛选与选中）
        </button>
        <span className="cpv-foot-right">
          <button type="button" className="btn-ghost" disabled={!rows.length} onClick={() => void copy()}>
            复制合箱清单
          </button>
          <button type="button" className="btn-primary" disabled={!p.ok || !apiOnline || saving} onClick={() => void confirm()}>
            {saving ? "正在合箱…" : `合箱（${rows.length} 票）`}
          </button>
        </span>
      </footer>
    </section>
  );
}

function leftText(d: NonNullable<ParcelDeadline>): string {
  if (d.daysLeft < 0) return `已超期 ${-d.daysLeft} 天`;
  if (d.daysLeft === 0) return "今天到期";
  return `剩余 ${d.daysLeft} 天`;
}

function WeightInput({
  value,
  disabled,
  label,
  bad,
  onEdit,
  onSave,
}: {
  value: number | null;
  disabled: boolean;
  label: string;
  /** 没存上的原因 */
  bad?: string;
  onEdit: () => void;
  onSave: (v: string | null) => void;
}) {
  const [text, setText] = useState(value == null ? "" : String(value));
  const commit = (raw: string) => {
    const t = raw.trim();
    const same = t === "" ? value == null : Number(t) === value;
    if (!same) onSave(t === "" ? null : t);
  };
  return (
    <>
      <span className="cpv-weight">
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step={0.01}
          placeholder="未填"
          aria-label={label}
          aria-invalid={bad ? true : undefined}
          value={text}
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value);
            if (bad) onEdit();
          }}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
        <span>kg</span>
      </span>
      {bad ? (
        <span className="cpv-bad" role="alert">
          {bad}
        </span>
      ) : null}
    </>
  );
}
