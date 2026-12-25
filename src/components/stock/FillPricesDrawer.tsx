/** 补价格：列出所有没登记金额的单，一次填一批；可以粘贴亚马逊订单页的文字自动对上，或点邮件里写过的金额，看过再保存。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type KeyboardEvent } from "react";
import type { UnpricedOrder } from "../../../shared/contracts/stock.ts";
import { orderDayText, RATE_DAY_NOTE } from "../../../shared/domain/orderDayText.ts";
import { applyPaste, isPicked, readAmount, readPaste, type PastedDay, type PasteSummary, type PriceDraft } from "../../../shared/domain/orderPaste.ts";
import { fetchUnpriced, fillOrderCosts, fillOrderDays, UNPRICED_KEY } from "../../lib/stockApi.ts";
import { dropPriceDrafts, readPriceDrafts, setPriceDrafts, usePriceDrafts } from "../../lib/priceDrafts.ts";
import { CurrencySelect } from "../CostForm.tsx";
import { Drawer, Thumb } from "./parts.tsx";

const BATCH = 500;
/** unsure：分不清金额、日期是哪一单的，有几张 */
type Pasted = PasteSummary & { unsure: number };

export function FillPricesDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: UNPRICED_KEY, queryFn: fetchUnpriced });
  const drafts = usePriceDrafts();
  const [pasted, setPasted] = useState<Pasted | "none" | null>(null);
  const [days, setDays] = useState<PastedDay[]>([]);
  const [daysSaved, setDaysSaved] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const orders = q.data?.orders ?? [];
  const draftOf = (o: UnpricedOrder): PriceDraft => drafts[o.orderId] ?? { amount: "", currency: o.currency };
  const bad = (d: PriceDraft) => Boolean(d.amount.trim()) && readAmount(d.amount, d.currency) == null;
  const odd = orders.filter((o) => draftOf(o).pasted && draftOf(o).currency !== o.currency).length;
  const written = orders.filter((o) => draftOf(o).amount.trim());
  const set = (o: UnpricedOrder, patch: Partial<PriceDraft>) => setPriceDrafts({ ...readPriceDrafts(), [o.orderId]: { ...draftOf(o), pasted: false, ...patch } });

  const takeText = (text: string) => {
    if (!text.trim()) return;
    const { orders: found, days, unsure } = readPaste(text);
    setDays(days);
    setDaysSaved("");
    if (!found.length && !unsure) return setPasted("none");
    const r = applyPaste(orders, readPriceDrafts(), found);
    setPriceDrafts(r.drafts);
    setPasted({ ...r.summary, unsure });
  };
  const saveDays = async () => {
    setBusy(true);
    try {
      let changed = 0;
      for (let i = 0; i < days.length; i += BATCH) changed += (await fillOrderDays(days.slice(i, i + BATCH))).changed;
      setDays([]);
      setDaysSaved(changed ? `记上了 ${changed} 单的下单日期，已经有日期的没动` : "这些单都已经有下单日期，或不在看板里，没有要记的");
      if (changed) void queryClient.invalidateQueries();
    } catch (e) {
      setDaysSaved((e as Error).message);
    }
    setBusy(false);
  };
  const onEnter = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const boxes = [...listRef.current!.querySelectorAll("input")];
    const next = boxes[boxes.indexOf(e.target) + 1];
    if (next) next.select();
    else saveRef.current?.focus();
  };
  const save = async () => {
    setError("");
    const wrong = written.filter((o) => bad(draftOf(o)));
    if (wrong.length) {
      setChecked(true);
      setError(`有 ${wrong.length} 单的金额看不懂，改好再保存`);
      listRef.current?.querySelector<HTMLInputElement>(`input[data-order="${wrong[0]!.orderId}"]`)?.focus();
      return;
    }
    const items = written.map((o) => ({ orderId: o.orderId, amount: readAmount(draftOf(o).amount, draftOf(o).currency)!, currency: draftOf(o).currency }));
    setBusy(true);
    let changed = 0;
    try {
      for (let i = 0; i < items.length; i += BATCH) {
        const part = items.slice(i, i + BATCH);
        changed += (await fillOrderCosts(part)).changed;
        dropPriceDrafts(part.map((x) => x.orderId));
      }
      const left = orders.length - items.length;
      onDone([`已补 ${changed} 单的金额`, items.length > changed ? `${items.length - changed} 单已经有金额，没动` : "", left ? `还有 ${left} 单没填` : ""].filter(Boolean).join("，"));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const pieces = orders.reduce((n, o) => n + o.pieces, 0);
  const sold = orders.filter((o) => !o.held).length;
  return (
    <Drawer
      title="补价格"
      sub={q.data && orders.length ? <span>{orders.length} 单没有金额，共 {pieces} 件{sold ? `；其中 ${sold} 单已经卖出，补了才算得出利润` : ""}</span> : undefined}
      onClose={onClose}
      busy={busy}
      foot={<>
        <p className="trade-foot-sum"><span>已填 {written.length} 单</span><small>{orders.length > written.length ? `还有 ${orders.length - written.length} 单空着，可以下次再填` : "都填了"}</small></p>
        <button ref={saveRef} type="button" className="btn-primary" disabled={busy || !written.length} onClick={() => void save()}>{busy ? "正在保存…" : written.length ? `保存 ${written.length} 单` : "保存"}</button>
      </>}
    >
      <div className="trade-form">
        {orders.length ? (
          <div className="price-paste">
            <label htmlFor="price-paste">从亚马逊粘贴</label>
            <small id="price-paste-hint">打开亚马逊「我的订单」，全选、复制，粘贴到这里，会按订单号填好金额，也能认出下单日期。有几页就分几次粘贴。文字只在这台设备上认，不上传也不保存。</small>
            <textarea
              id="price-paste" rows={2} value="" aria-describedby="price-paste-hint" placeholder="在这里粘贴" disabled={busy} autoComplete="off" spellCheck={false}
              onPaste={(e) => { e.preventDefault(); takeText(e.clipboardData.getData("text/plain")); }}
              onChange={(e) => takeText(e.target.value)}
            />
            <div role="status">
              {pasted ? <PasteResult result={pasted} odd={odd} /> : null}
              {daysSaved ? <p className="price-result">{daysSaved}。</p> : null}
            </div>
            {days.length ? (
              <div className="price-days">
                <small>还认出 {days.length} 单的下单日期，折人民币要用。看一眼对不对，再记到空着的单上</small>
                <ul>{days.map((d) => <li key={d.orderNo}>{d.orderNo} · {d.day}</li>)}</ul>
                <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void saveDays()}>记到空着的单上</button>
              </div>
            ) : null}
          </div>
        ) : null}
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在找没有金额的订单…</p> : null}
        {orders.length ? <p className="od-muted">填整单实际付的钱（含运费和预收的税），不是单价。会折成人民币（{RATE_DAY_NOTE}），再分到每一件。用了礼品卡或积分的单，页面上的合计可能已经减掉，要自己加回来。</p> : null}
        <ul ref={listRef} className="trade-picked" aria-label="没有金额的订单" onKeyDown={onEnter}>
          {orders.map((o) => (
            <PriceRow key={o.orderId} order={o} draft={draftOf(o)} wrong={checked && bad(draftOf(o))} busy={busy} onChange={(patch) => set(o, patch)} />
          ))}
        </ul>
        {q.data && !orders.length ? <p className="trade-empty">每单都有金额了。</p> : null}
        {q.data?.noRate ? <p className="od-muted">另有 {q.data.noRate} 单已经有金额，只是缺那天的汇率，折不成人民币（{RATE_DAY_NOTE}），不用在这里补。</p> : null}
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </div>
    </Drawer>
  );
}

function PasteResult({ result: r, odd }: { result: Pasted | "none"; /** 填好了、但币种和站点默认不一样的单数 */ odd: number }) {
  if (r === "none") return <p className="price-result" data-tone="warn">没认出订单号。请在「我的订单」页面全选后再复制。</p>;
  const lines = [
    r.filled ? `填好 ${r.filled} 单，看过再保存` : "",
    r.choose ? `${r.choose} 单要你选一个金额，下面标出来了` : "",
    odd ? `${odd} 单的币种和站点默认的不一样，确认一下` : "",
    r.unsure ? `有 ${r.unsure} 张没认出来，请一张一张贴` : "",
    r.noAmount ? `${r.noAmount} 单有单号，没认出合计金额` : "",
    r.unknown ? `${r.unknown} 个单号不在下面这张表里（已经有金额，或看板里没有这单）` : "",
  ].filter(Boolean);
  return <p className="price-result" data-tone={r.filled && !r.choose && !r.unsure && !odd ? undefined : "warn"}>{lines.join("；")}。</p>;
}

function PriceRow({ order: o, draft: d, wrong, busy, onChange }: { order: UnpricedOrder; draft: PriceDraft; wrong: boolean; busy: boolean; onChange: (patch: Partial<PriceDraft>) => void }) {
  const options = d.options ?? [];
  const choose = options.length > 1 || (options.length === 1 && !isPicked(d, options[0]!));
  const settled = options.some((x) => isPicked(d, x));
  const note = `price-note-${o.orderId}`;
  return (
    <li className="price-row" data-choose={(choose && !settled) || (d.pasted && d.currency !== o.currency) || undefined}>
      <Thumb src={o.thumb} name={o.name} />
      <span>
        <strong>{o.name}{o.kinds > 1 ? ` 等 ${o.kinds} 种` : ""}</strong>
        <small>{o.platform} · {o.orderNo ?? "没有单号"}</small>
        <small>{[orderDayText(o.orderedDay, o.dayRecorded), o.pieces > 1 ? `共 ${o.pieces} 件，填整单的钱` : "", o.held ? "" : "已卖出"].filter(Boolean).join(" · ")}</small>
      </span>
      <span className="trade-inline">
        <input
          data-order={o.orderId} aria-label={`${o.name} 整单实付`} aria-invalid={wrong || undefined} aria-describedby={wrong ? note : undefined}
          inputMode="decimal" enterKeyHint="next" autoComplete="off" placeholder="整单实付" value={d.amount} disabled={busy}
          onChange={(e) => onChange({ amount: e.target.value })}
          onBlur={() => { const v = readAmount(d.amount, d.currency); if (v && v !== d.amount) onChange({ amount: v, pasted: d.pasted }); }}
        />
        <CurrencySelect value={d.currency} onChange={(currency) => onChange({ currency })} disabled={busy} />
      </span>
      {wrong ? <small id={note} className="price-wrong">{d.currency === "JPY" ? "日元填整数，比如 12345" : "看不懂这个金额，比如 1234.56"}</small> : null}
      {d.currency !== o.currency && d.amount.trim() ? <small className="price-note">币种和站点默认的 {o.currency} 不一样，确认一下</small> : null}
      {o.mailed.length ? (
        <span className="price-options" role="group" aria-label={`${o.name} 邮件里的金额`}>
          <small>邮件里写过，点一下填上</small>
          {o.mailed.map((x) => (
            <span key={`${x.amount}${x.currency}`} className="price-mailed">
              <button type="button" className="btn-secondary btn-sm" aria-pressed={isPicked(d, x)} disabled={busy} onClick={() => onChange({ amount: x.amount, currency: x.currency })}>{Number(x.amount).toLocaleString("zh-CN")} {x.currency}</button>
              <small>{x.what}</small>
            </span>
          ))}
        </span>
      ) : null}
      {choose ? (
        <span className="price-options" role="group" aria-label={`${o.name} 粘贴里的金额`}>
          <small>{options.length > 1 ? "粘贴里有几个金额，选一个" : "粘贴里是"}</small>
          {options.map((x) => <button key={`${x.amount}${x.currency}`} type="button" className="btn-secondary btn-sm" aria-pressed={isPicked(d, x)} disabled={busy} onClick={() => onChange(x)}>{Number(x.amount).toLocaleString("zh-CN")} {x.currency}</button>)}
        </span>
      ) : null}
    </li>
  );
}
