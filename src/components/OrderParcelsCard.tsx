/**
 * 运单详情「包裹和商品」（v3.11.0）：一个订单号下面有几个包裹、各自什么单号、装着哪几件、每件多少钱、整单实付多少。
 * 点「编辑」一次改完、一次存；存不上时填的都还在。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { looseShares, MAX_PARCELS, type ParcelShare, type ParcelsView } from "../../shared/domain/parcels.ts";
import { AMOUNT_CURRENCIES } from "../domain/orderInput.ts";
import { stageChipFor } from "../lib/forwardingApi.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { fetchParcels, parcelsKey, ParcelsStale, saveParcels } from "../lib/parcelsApi.ts";
import { addItem, addParcel, amountGap, bodyOf, dropItem, dropParcel, formOf, formTotal, moveAll, placed, pricesMixed, setCount, setNumber, setPrice, setQuantity, shown, takeTotal, type ParcelsForm } from "../lib/parcelsForm.ts";
import { TRADE_KEY } from "../lib/stockApi.ts";
import { packageStageLabel } from "../lib/syncHealth.ts";
import type { Shipment } from "../types.ts";
import { COMMON_CARRIERS } from "./CarrierChips.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { StatusLight } from "./StatusLight.tsx";
import type { Notify } from "./Toast.tsx";

const money = (v: string | null, currency: string | null) => (v ? `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}` : "");

export function OrderParcelsCard({
  orderId,
  packageId,
  siblings,
  nowMs,
  onOpen,
  onNotify,
  onOrderRead,
  onOrdersChanged,
}: {
  orderId: string;
  /** 这一页正在看的包裹 */
  packageId: string;
  /** 这一单在看板上的几行：灯和状态用它们的，和别处一样 */
  siblings: Shipment[];
  nowMs: number;
  onOpen?: (pageId: string) => void;
  onNotify?: Notify;
  onOrderRead?: (order: ApiOrder) => void;
  onOrdersChanged?: () => void | Promise<void>;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: parcelsKey(orderId), queryFn: () => fetchParcels(orderId), staleTime: 30_000 });
  // 别处改了这一单（上面的「编辑」、收信、查件认出承运商）：重新读
  const sign = siblings.map((s) => [s.serverPackageId, s.trackingNo, s.carrierName, s.rowVersion].join("|")).join();
  const seen = useRef(sign);
  useEffect(() => {
    if (seen.current === sign) return;
    seen.current = sign;
    void qc.invalidateQueries({ queryKey: parcelsKey(orderId) });
  }, [sign, orderId, qc]);

  /** 打开编辑框时的样子：开着的时候后台又读到新的，不换掉正在填的 */
  const [edit, setEdit] = useState<{ view: ParcelsView; add: boolean } | null>(null);
  const view = q.data;

  async function saved(r: Awaited<ReturnType<typeof saveParcels>>) {
    qc.setQueryData(parcelsKey(orderId), r.view);
    setEdit(null);
    onNotify?.(r.added.length ? `已存好，加了 ${r.added.length} 个包裹` : "已存好");
    void qc.invalidateQueries({ queryKey: TRADE_KEY });
    void qc.invalidateQueries({ queryKey: ["order-allocations", orderId] });
    if (r.order) onOrderRead?.(r.order);
    else void onOrdersChanged?.();
    // 新单号在后台查着，查到了页面跟着换
    if (r.tracked.length) for (const ms of [5000, 15_000]) window.setTimeout(() => void onOrdersChanged?.(), ms);
  }

  return (
    <section className="detail-stitch-legs parcels" aria-labelledby="detail-parcels-h">
      <header className="detail-stitch-panel-head">
        <h3 id="detail-parcels-h">包裹和商品</h3>
        {view && !edit ? (
          <button type="button" className="detail-route-map" onClick={() => setEdit({ view, add: false })}>
            编辑
          </button>
        ) : null}
      </header>
      {q.error && !view ? (
        <p className="form-msg form-msg-error" role="alert">
          {(q.error as Error).message}{" "}
          <button type="button" className="fwd-link" onClick={() => void q.refetch()}>
            再读一次
          </button>
        </p>
      ) : null}
      {edit ? (
        <ParcelsEditor
          view={edit.view}
          addOne={edit.add}
          onCancel={() => setEdit(null)}
          onSaved={saved}
          onReread={async () => {
            const r = await q.refetch();
            if (r.data) setEdit({ view: r.data, add: false });
          }}
        />
      ) : view ? (
        <ParcelsList view={view} packageId={packageId} siblings={siblings} nowMs={nowMs} onOpen={onOpen} onAdd={() => setEdit({ view, add: true })} />
      ) : null}
    </section>
  );
}

function ItemLines({ view, shares }: { view: ParcelsView; shares: readonly ParcelShare[] }) {
  const itemOf = new Map(view.items.map((i) => [i.id, i]));
  return (
    <ul className="parcel-items">
      {shares.map((s) => {
        const it = itemOf.get(s.itemId);
        return it ? (
          <li key={s.itemId} data-off={it.cancelled ? "true" : undefined}>
            <span className="parcel-item-name" title={it.name}>{it.name}</span>
            <span className="parcel-item-n">×{s.quantity}</span>
            <span className="parcel-item-price">{it.cancelled ? "已取消" : money(it.unitPrice, view.currency) || "没填价格"}</span>
          </li>
        ) : null;
      })}
    </ul>
  );
}

function ParcelsList({ view, packageId, siblings, nowMs, onOpen, onAdd }: { view: ParcelsView; packageId: string; siblings: Shipment[]; nowMs: number; onOpen?: (pageId: string) => void; onAdd: () => void }) {
  const rowOf = new Map(siblings.map((s) => [s.serverPackageId, s]));
  const loose = looseShares(view.items, view.parcels);
  const many = view.parcels.length > 1;
  return (
    <>
      <p className="parcel-total">
        订单实付 <b>{money(view.amount, view.currency) || "没填"}</b>
      </p>
      <ol className="parcel-list">
        {view.parcels.map((p, i) => {
          const row = rowOf.get(p.id);
          const chip = row ? stageChipFor(row, nowMs) : null;
          const here = p.id === packageId;
          return (
            <li key={p.id} className="parcel" data-here={many && here ? "true" : undefined}>
              <div className="parcel-head">
                <b>包裹 {i + 1}</b>
                <span className="pk-state">
                  {chip ? <StatusLight light={chip.light} /> : null}
                  <span>{chip?.text ?? packageStageLabel(p.stage)}</span>
                </span>
                {many && here ? <small>正在看这个</small> : null}
                {many && !here && row && onOpen ? (
                  <button type="button" className="fwd-link" onClick={() => onOpen(row.pageId || row.id)}>
                    打开
                  </button>
                ) : null}
              </div>
              <p className="parcel-no">
                {p.carrier ? <span>{p.carrier}</span> : null}
                {p.trackingNo ? (
                  <>
                    <code className="mono-track">{p.trackingNo}</code>
                    <CopyButton text={p.trackingNo} />
                  </>
                ) : (
                  <span className="parcel-none">还没有单号</span>
                )}
              </p>
              {p.items.length ? <ItemLines view={view} shares={p.items} /> : many || loose.length ? <p className="field-hint">还没选里面是哪几件</p> : null}
            </li>
          );
        })}
      </ol>
      {loose.length ? (
        <div className="parcel-loose">
          <p>{view.parcels.length ? "这几件还没选在哪个包裹，点「编辑」选一下：" : "这一单还没有包裹："}</p>
          <ItemLines view={view} shares={loose} />
        </div>
      ) : null}
      {view.parcels.length < MAX_PARCELS ? (
        <button type="button" className="detail-leg-add" onClick={onAdd}>
          {view.parcels.length ? "＋ 再加一个包裹" : "＋ 加一个包裹"}
        </button>
      ) : null}
    </>
  );
}

let made = 0;
const newKey = () => `new-${(made += 1)}`;

function ParcelsEditor({ view, addOne, onCancel, onSaved, onReread }: { view: ParcelsView; addOne: boolean; onCancel: () => void; onSaved: (r: Awaited<ReturnType<typeof saveParcels>>) => Promise<void>; onReread: () => Promise<void> }) {
  const [form, setForm] = useState<ParcelsForm>(() => (addOne || !view.parcels.length ? addParcel(view, formOf(view), newKey()) : formOf(view)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; stale?: boolean } | null>(null);
  const lastNo = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (addOne) lastNo.current?.focus();
  }, [addOne]);

  const now = shown(view, form);
  const live = now.items.filter((i) => !i.cancelled);
  const fresh = new Set(form.extra.map((x) => x.key));
  // 只有一个包裹时本来不用选；有货没选在里面的（别的包裹删掉了），也要能选
  const many = form.parcels.length > 1 || (form.parcels.length === 1 && looseShares(view.items, view.parcels).length > 0);
  const total = formTotal(now, form);
  const gap = amountGap(now, form);
  const set = (next: ParcelsForm) => {
    setForm(next);
    setError(null);
  };
  const row = (key: string, patch: Partial<ParcelsForm["parcels"][number]>) => set({ ...form, parcels: form.parcels.map((p) => (p.key === key ? { ...p, ...patch } : p)) });

  async function submit() {
    if (busy) return;
    const b = bodyOf(view, form);
    if (!b.ok) return setError({ text: b.message });
    if (!b.changed) return onCancel();
    setBusy(true);
    setError(null);
    try {
      await onSaved(await saveParcels(view.orderId, b.body));
    } catch (e) {
      setError({ text: (e as Error).message, stale: e instanceof ParcelsStale });
      setBusy(false);
    }
  }

  return (
    <form
      className="parcel-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={busy}>
        <legend>包裹</legend>
        {form.parcels.map((p, i) => (
          <div key={p.key} className="parcel-edit-box">
            <div className="parcel-head">
              <b>包裹 {i + 1}</b>
              {!p.id ? <small>新加的</small> : null}
              {!p.id ? (
                <button type="button" className="fwd-link" onClick={() => set(dropParcel(form, p.key))}>
                  不加了
                </button>
              ) : null}
            </div>
            <label className="field">
              <span>运单号</span>
              <input ref={i === form.parcels.length - 1 ? lastNo : undefined} value={p.trackingNo} disabled={p.boxed} autoComplete="off" placeholder="还没有就空着，以后再填" onChange={(e) => set(setNumber(form, p.key, e.target.value))} />
            </label>
            <label className="field">
              <span>承运商</span>
              <input value={p.carrier} disabled={p.boxed} autoComplete="off" list="parcel-carriers" placeholder="可空着，按单号认" onChange={(e) => row(p.key, { carrier: e.target.value })} />
            </label>
            {p.boxed ? <p className="field-hint">在合箱里发出，单号跟着箱子走。要改到「我的转运」里改。</p> : null}
          </div>
        ))}
        <datalist id="parcel-carriers">
          {COMMON_CARRIERS.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        {form.parcels.length < MAX_PARCELS ? (
          <button type="button" className="detail-leg-add" onClick={() => set(addParcel(now, form, newKey()))}>
            ＋ 再加一个包裹
          </button>
        ) : null}
      </fieldset>

      <fieldset disabled={busy}>
        <legend>商品和金额</legend>
        {live.map((it) => {
          const left = it.quantity - placed(form, it.id);
          const at = form.parcels.find((p) => form.put[it.id]?.[p.key])?.key ?? "";
          return (
            <div key={it.id} className="parcel-edit-box">
              {fresh.has(it.id) ? (
                <>
                  <div className="parcel-head">
                    <small>新加的商品</small>
                    <button type="button" className="fwd-link" onClick={() => set(dropItem(form, it.id))}>
                      不加了
                    </button>
                  </div>
                  <label className="field">
                    <span>商品名称</span>
                    <input value={it.name} autoComplete="off" autoFocus onChange={(e) => set({ ...form, extra: form.extra.map((x) => (x.key === it.id ? { ...x, name: e.target.value } : x)) })} />
                  </label>
                </>
              ) : (
                <p className="parcel-edit-name">{it.name}</p>
              )}
              <div className="parcel-edit-row parcel-price-row">
                <label className="field">
                  <span>一件多少钱{form.currency ? `（${form.currency}）` : ""}</span>
                  <input value={form.prices[it.id] ?? ""} inputMode="decimal" autoComplete="off" placeholder="没填" onChange={(e) => set(setPrice(now, form, it.id, e.target.value))} />
                </label>
                <label className="field">
                  <span>件数</span>
                  <input value={form.counts[it.id] ?? ""} inputMode="numeric" autoComplete="off" onChange={(e) => set(setQuantity(form, it.id, e.target.value))} />
                </label>
              </div>
              {many && it.quantity <= 1 ? (
                <label className="field">
                  <span>在哪个包裹</span>
                  <select value={at} onChange={(e) => set(moveAll(now, form, it.id, e.target.value))}>
                    <option value="">还没定</option>
                    {form.parcels.map((p, i) => (
                      <option key={p.key} value={p.key}>
                        包裹 {i + 1}
                        {p.trackingNo.trim() ? ` · ${p.trackingNo.trim().slice(-6)}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {many && it.quantity > 1 ? (
                <div className="parcel-counts" role="group" aria-label={`${it.name}：每个包裹里几件`}>
                  {form.parcels.map((p, i) => (
                    <label key={p.key}>
                      <span>包裹 {i + 1}</span>
                      <input type="number" min={0} max={it.quantity} inputMode="numeric" value={String(form.put[it.id]?.[p.key] ?? 0)} onChange={(e) => set(setCount(now, form, it.id, p.key, Number(e.target.value)))} />
                    </label>
                  ))}
                </div>
              ) : null}
              {many && left ? (
                <small className="parcel-left" data-bad={left < 0 ? "true" : undefined}>
                  {left > 0 ? (it.quantity > 1 ? `还有 ${left} 件没定在哪个包裹` : "") : `分到包裹里的多了 ${-left} 件`}
                </small>
              ) : null}
            </div>
          );
        })}
        <button type="button" className="detail-leg-add" onClick={() => set(addItem(form, newKey()))}>
          ＋ 加一样商品
        </button>
        <div className="parcel-edit-row parcel-paid">
          <label className="field">
            <span>订单实付</span>
            <input value={form.amount} inputMode="decimal" autoComplete="off" placeholder="整单付了多少" onChange={(e) => set({ ...form, amount: e.target.value, follow: false })} />
          </label>
          <label className="field">
            <span>币种</span>
            <select value={form.currency} onChange={(e) => set({ ...form, currency: e.target.value })}>
              <option value="">没选</option>
              {AMOUNT_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} {c.name}
                </option>
              ))}
              {form.currency && !AMOUNT_CURRENCIES.some((c) => c.code === form.currency) ? <option value={form.currency}>{form.currency}</option> : null}
            </select>
          </label>
        </div>
        {total != null && gap !== 0 ? (
          <p className="field-hint">
            商品加起来 {total}
            {gap == null ? "" : `，实付${gap > 0 ? "多" : "少"} ${Math.abs(gap)}（运费、税、优惠会差一点，正常）`}{" "}
            <button type="button" className="fwd-link" onClick={() => set(takeTotal(now, form))}>
              按商品加起来
            </button>
          </p>
        ) : null}
        {live.length > 1 ? (
          <p className="field-hint">{pricesMixed(live.map((i) => ({ cancelled: false, price: form.prices[i.id]?.trim() }))) ? "有的没填价格，成本会每件平均分。都填上才按价格分。" : "每件的成本：实付按各自的价格分。"}</p>
        ) : null}
      </fieldset>

      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error.text}{" "}
          {error.stale ? (
            <button type="button" className="fwd-link" onClick={() => void onReread()}>
              读新的
            </button>
          ) : null}
        </p>
      ) : null}
      <div className="detail-edit-actions">
        <button type="submit" className="btn-primary btn-sm" disabled={busy}>
          {busy ? "正在存…" : "保存"}
        </button>
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}
