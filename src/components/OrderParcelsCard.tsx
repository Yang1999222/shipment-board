/**
 * 运单详情「包裹和商品」（v3.11.0）：一个订单号下面有几个包裹、各自什么单号、装着哪几件、每件多少钱、整单实付多少。
 * 点「编辑」一次改完、一次存；存不上时填的都还在。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { looseShares, MAX_PARCELS, overShares, priceText, type ParcelMarks, type ParcelShare, type ParcelsView } from "../../shared/domain/parcels.ts";
import { nameKey } from "../../shared/domain/stock.ts";
import { AMOUNT_CURRENCIES } from "../domain/orderInput.ts";
import { stageChipFor } from "../lib/forwardingApi.ts";
import type { ApiOrder } from "../lib/ordersApi.ts";
import { fetchParcels, parcelsKey, trySave, type ParcelsSaved } from "../lib/parcelsApi.ts";
import { addItem, addParcel, amountGap, bodyOf, canPick, dropItem, dropParcel, formOf, formTotal, moveAll, placed, pricesMixed, setCarrier, setCount, setNumber, setPrice, setQuantity, shown, stayingText, takeMailed, takeTotal, type ParcelsForm } from "../lib/parcelsForm.ts";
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
  type Opened = { view: ParcelsView; add?: boolean; /** 照发货信先填好 */ mailed?: boolean };
  const [edit, setEdit] = useState<Opened | null>(null);
  /** 刚存完要说的：拿出来了、却还留在原来包裹里的。再点「编辑」就收起来 */
  const [stayed, setStayed] = useState<{ orderId: string; lines: string[] } | null>(null);
  const open = (next: Opened) => {
    setStayed(null);
    setEdit(next);
  };
  const view = q.data;
  // 编辑框收起来以后光标回到「编辑」，不然键盘要从头按起
  const editButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !edit) editButton.current?.focus();
    wasOpen.current = edit !== null;
  }, [edit]);

  function saved(r: ParcelsSaved) {
    qc.setQueryData(parcelsKey(orderId), r.view);
    setEdit(null);
    setStayed({ orderId, lines: r.stayed ?? [] });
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
          <button ref={editButton} type="button" className="detail-route-map" aria-label="编辑包裹和商品" onClick={() => open({ view })}>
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
      {!edit && stayed?.orderId === orderId
        ? stayed.lines.map((line) => (
            <p key={line} className="form-msg form-msg-warn" role="status">
              {line}
            </p>
          ))
        : null}
      {edit ? (
        <ParcelsEditor opened={edit.view} addOne={edit.add} mailed={edit.mailed} onCancel={() => setEdit(null)} onSaved={saved} />
      ) : view ? (
        <>
          <MailedHint view={view} onTake={() => open({ view, mailed: true })} />
          <ParcelsList view={view} packageId={packageId} siblings={siblings} nowMs={nowMs} onOpen={onOpen} onAdd={() => open({ view, add: true })} />
        </>
      ) : null}
    </section>
  );
}

/** 发货信里说的包裹比看板里的多、或者还没选里面是什么：列出来，点一下照信填好，人核对过再存。 */
function MailedHint({ view, onTake }: { view: ParcelsView; onTake: () => void }) {
  const { mailed } = view;
  if (!mailed) return null;
  const have = view.parcels.filter((p) => p.stage !== "cancelled").length;
  const name = new Map(view.items.map((i) => [i.id, i.name]));
  return (
    <div className="parcel-loose parcel-mailed">
      <p>
        发货信说这一单分 {mailed.length} 个包裹寄，看板里{have < mailed.length ? `${have ? `只有 ${have} 个` : "还没有"}` : "还没选哪件在哪个包裹"}：
      </p>
      <ul>
        {mailed.map((m, i) => (
          <li key={i}>
            {Number(m.day.slice(5, 7))} 月 {Number(m.day.slice(8))} 日来的信：{m.items.map((s) => `${name.get(s.itemId)} ×${s.quantity}`).join("、")}
          </li>
        ))}
      </ul>
      <button type="button" className="btn-secondary btn-sm" onClick={onTake}>
        照信分好
      </button>
    </div>
  );
}

/** 几个都在等单号：能分清是哪一个的几样，费用在前 */
function MarkLines({ marks, n }: { marks?: ParcelMarks; n: number }) {
  const lines = [...(marks?.costLines ?? []), ...(marks?.lines ?? [])];
  return lines.length ? (
    <ul className="parcel-marks" aria-label={`包裹 ${n} 和别的不一样的地方`}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  ) : null;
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
  const over = overShares(view.items, view.parcels);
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
                  <button type="button" className="fwd-link" aria-label={`打开包裹 ${i + 1}`} onClick={() => onOpen(row.pageId || row.id)}>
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
              <MarkLines marks={p.marks} n={i + 1} />
              {p.items.length ? <ItemLines view={view} shares={p.items} /> : (many || loose.length) && p.stage !== "cancelled" ? <p className="field-hint">还没选里面是哪几件</p> : null}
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
      {over.map((s) => {
        const it = view.items.find((i) => i.id === s.itemId)!;
        return (
          <p key={s.itemId} className="form-msg form-msg-warn">
            「{it.name.length > 24 ? `${it.name.slice(0, 24)}…` : it.name}」一共 {it.quantity} 件，包裹里写着 {it.quantity + s.quantity} 件，多了 {s.quantity} 件。点「编辑」改一下。
          </p>
        );
      })}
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

export function ParcelsEditor({ opened, addOne, mailed, onCancel, onSaved }: { opened: ParcelsView; addOne?: boolean; /** 打开时先照发货信填好 */ mailed?: boolean; onCancel: () => void; onSaved: (r: ParcelsSaved) => void }) {
  /** view：填的这些是照哪一份改的；没存上、重新读过以后换成新的 */
  const [{ view, form }, setState] = useState<{ view: ParcelsView; form: ParcelsForm }>(() => ({ view: opened, form: addOne ? addParcel(opened, formOf(opened), newKey()) : mailed ? takeMailed(opened, formOf(opened), newKey) : formOf(opened) }));
  const [busy, setBusy] = useState(false);
  /** 连点、连按回车时，灰掉之前的那几下 */
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLFormElement>(null);
  const lastNo = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const addItemButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  // 光标：加包裹的放到新单号上；只是打开的放到编辑框上，手机不弹键盘
  useEffect(() => {
    if (addOne) lastNo.current?.focus();
    else boxRef.current?.focus({ preventScroll: true });
  }, [addOne]);
  const rows = useRef(form.parcels.length);
  useEffect(() => {
    if (form.parcels.length > rows.current) lastNo.current?.focus();
    else if (form.parcels.length < rows.current) addButton.current?.focus();
    rows.current = form.parcels.length;
  }, [form.parcels.length]);
  const extras = useRef(form.extra.length);
  useEffect(() => {
    if (form.extra.length < extras.current) addItemButton.current?.focus();
    extras.current = form.extra.length;
  }, [form.extra.length]);
  const id = useId();

  const now = shown(view, form);
  const live = now.items.filter((i) => !i.cancelled);
  const fresh = new Set(form.extra.map((x) => x.key));
  const many = canPick(view, form);
  const total = formTotal(now, form);
  const gap = amountGap(now, form);
  const set = (next: ParcelsForm) => {
    setState({ view, form: next });
    setError(null);
  };
  /** 同名的几样：分开买的，光看名字分不清，写上第几样 */
  const twin = (it: ParcelsView["items"][number]) => {
    const same = live.filter((i) => !fresh.has(i.id) && nameKey(i.name) === nameKey(it.name));
    return same.length > 1 ? `同名的 ${same.length} 样里第 ${same.indexOf(it) + 1} 样` : "";
  };

  async function submit() {
    if (sending.current) return;
    const b = bodyOf(view, form);
    if (!b.ok) return setError(b.message);
    if (!b.changed) return onCancel();
    sending.current = true;
    setBusy(true);
    setError(null);
    const r = await trySave(view, form, b.body);
    sending.current = false;
    if ("done" in r) return onSaved(r.done);
    rows.current = r.form.parcels.length;
    extras.current = r.form.extra.length;
    setState({ view: r.view, form: r.form });
    setError(r.text);
    setBusy(false);
  }
  // 存的时候格子都不能动，光标丢了：没存上就放到「保存」上
  useEffect(() => {
    if (error && !busy && document.activeElement === document.body) saveButton.current?.focus();
  }, [error, busy]);

  return (
    <form
      ref={boxRef}
      tabIndex={-1}
      aria-label="改包裹和商品"
      className="parcel-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {mailed ? <p className="form-msg form-msg-warn">已照发货信填好，还没存。亚马逊的信里不写快递单号，哪个单号装的是哪几样是按先后猜的：对一下，不对就在下面换，再点保存。</p> : null}
      <fieldset disabled={busy}>
        <legend>包裹</legend>
        {form.parcels.map((p, i) => (
          <div key={p.key} className="parcel-edit-box" role="group" aria-labelledby={`${id}-p${i}`}>
            <div className="parcel-head">
              <b id={`${id}-p${i}`}>包裹 {i + 1}</b>
              {!p.id ? <small>新加的</small> : p.off ? <small>已取消</small> : null}
              {!p.id ? (
                <button type="button" className="fwd-link" aria-label={`不加了：包裹 ${i + 1}`} onClick={() => set(dropParcel(view, form, p.key))}>
                  不加了
                </button>
              ) : null}
            </div>
            <MarkLines marks={view.parcels.find((x) => x.id === p.id)?.marks} n={i + 1} />
            <label className="field">
              <span>运单号</span>
              <input ref={i === form.parcels.length - 1 ? lastNo : undefined} aria-label={`包裹 ${i + 1} 的运单号`} value={p.trackingNo} disabled={p.boxed} autoComplete="off" placeholder="还没有就空着，以后再填" onChange={(e) => set(setNumber(form, p.key, e.target.value))} />
            </label>
            <label className="field">
              <span>承运商</span>
              <input aria-label={`包裹 ${i + 1} 的承运商`} value={p.carrier} disabled={p.boxed} autoComplete="off" list="parcel-carriers" placeholder="可空着，按单号认" onChange={(e) => set(setCarrier(form, p.key, e.target.value))} />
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
          <button ref={addButton} type="button" className="detail-leg-add" onClick={() => set(addParcel(now, form, newKey()))}>
            {form.parcels.length ? "＋ 再加一个包裹" : "＋ 加一个包裹"}
          </button>
        ) : null}
      </fieldset>

      <fieldset disabled={busy}>
        <legend>商品和金额</legend>
        {live.map((it, n) => {
          const left = it.quantity - placed(form, it.id);
          // 只有一件却写在几个包裹里的：说不准在哪个，让人选
          const at = left < 0 ? "" : (form.parcels.find((p) => form.put[it.id]?.[p.key])?.key ?? "");
          const same = twin(it);
          const isNew = fresh.has(it.id);
          const say = isNew ? it.name.trim() || "新加的商品" : same ? `${it.name}（${same}）` : it.name;
          const note = !many || it.quantity < 1 ? "" : left < 0 ? `分到包裹里的多了 ${-left} 件${it.quantity > 1 ? "" : "，选一下它在哪个包裹"}` : left > 0 && it.quantity > 1 ? `还有 ${left} 件没选在哪个包裹` : "";
          const staying = many && !isNew ? stayingText(view, form, it.id) : "";
          return (
            <div key={it.id} className="parcel-edit-box" role="group" aria-labelledby={`${id}-i${n}`}>
              {isNew ? (
                <>
                  <div className="parcel-head">
                    <small id={`${id}-i${n}`}>新加的商品</small>
                    <button type="button" className="fwd-link" aria-label={`不加了：${say}`} onClick={() => set(dropItem(view, form, it.id))}>
                      不加了
                    </button>
                  </div>
                  <label className="field">
                    <span>商品名称</span>
                    <input value={it.name} autoComplete="off" autoFocus onChange={(e) => set({ ...form, extra: form.extra.map((x) => (x.key === it.id ? { ...x, name: e.target.value } : x)) })} />
                  </label>
                </>
              ) : (
                <p className="parcel-edit-name" id={`${id}-i${n}`}>
                  {it.name}
                  {same ? <small> {same}</small> : null}
                </p>
              )}
              <div className="parcel-edit-row parcel-price-row">
                <label className="field">
                  <span>一件多少钱{form.currency ? `（${form.currency}）` : ""}</span>
                  <input aria-label={`${say} 一件多少钱`} value={form.prices[it.id] ?? ""} inputMode="decimal" autoComplete="off" placeholder="没填" onChange={(e) => set(setPrice(now, form, it.id, e.target.value))} />
                </label>
                <label className="field">
                  <span>件数</span>
                  <input aria-label={`${say} 件数`} value={form.counts[it.id] ?? ""} inputMode="numeric" autoComplete="off" onChange={(e) => set(setQuantity(form, it.id, e.target.value))} />
                </label>
              </div>
              {many && it.quantity <= 1 ? (
                <label className="field">
                  <span>在哪个包裹</span>
                  <select aria-label={`${say} 在哪个包裹`} value={at} onChange={(e) => set(moveAll(now, form, it.id, e.target.value))}>
                    <option value="">{left < 0 ? "选一个" : "没选包裹"}</option>
                    {form.parcels.map((p, i) =>
                      p.off && !form.put[it.id]?.[p.key] ? null : (
                        <option key={p.key} value={p.key}>
                          包裹 {i + 1}
                          {p.trackingNo.trim() ? ` · ${p.trackingNo.trim().slice(-6)}` : ""}
                          {p.off ? "（已取消）" : ""}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              ) : null}
              {many && it.quantity > 1 ? (
                <div className="parcel-counts" role="group" aria-label={`${say} 每个包裹里几件`}>
                  {form.parcels.map((p, i) =>
                    p.off && !form.put[it.id]?.[p.key] ? null : (
                      <label key={p.key}>
                        <span>
                          包裹 {i + 1}
                          {p.off ? "（已取消）" : ""}
                        </span>
                        <input type="number" min={0} max={it.quantity} inputMode="numeric" aria-label={`${say} 包裹 ${i + 1} 里几件`} value={String(form.put[it.id]?.[p.key] ?? 0)} onChange={(e) => set(setCount(now, form, it.id, p.key, Number(e.target.value)))} />
                      </label>
                    ),
                  )}
                </div>
              ) : null}
              {note ? (
                <small className="parcel-left" data-bad={left < 0 ? "true" : undefined}>
                  {note}
                </small>
              ) : null}
              {staying ? (
                <small className="parcel-staying" role="status">
                  {staying}
                </small>
              ) : null}
            </div>
          );
        })}
        {live.length || !view.items.length ? (
          <button ref={addItemButton} type="button" className="detail-leg-add" onClick={() => set(addItem(form, newKey()))}>
            ＋ 加一样商品
          </button>
        ) : (
          <p className="field-hint">商品都取消了，这里只能改包裹和金额。</p>
        )}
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
          <p className="field-hint">{pricesMixed(live.map((i) => ({ cancelled: false, price: priceText(form.prices[i.id]) }))) ? "有的没填价格，成本会每件平均分。都填上才按价格分。" : "每件的成本：实付按各自的价格分。"}</p>
        ) : null}
      </fieldset>

      <div className="parcel-save">
        {error ? (
          <p className="form-msg form-msg-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="detail-edit-actions">
          <button ref={saveButton} type="submit" className="btn-primary btn-sm" disabled={busy}>
            {busy ? "正在存…" : "保存"}
          </button>
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </form>
  );
}
