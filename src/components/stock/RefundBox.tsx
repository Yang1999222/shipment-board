/** 运单详情 · 退款（v3.13.0）：商家退了多少、哪种币、退的是哪几件，货退没退回去。成本跟着减。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { StockUnitView } from "../../../shared/contracts/stock.ts";
import type { RefundHint } from "../../../shared/contracts/refundMail.ts";
import { refundProblem, type RefundView } from "../../../shared/domain/refund.ts";
import { parseAmountText } from "../../domain/orderInput.ts";
import { costText, todayBeijing } from "../../lib/costText.ts";
import { useMailRefs } from "../../lib/mailRefs.ts";
import { fullRefund, hintMoney, hintSaid, refundable, refundCurrency, startFromMail } from "../../lib/refundForm.ts";
import { addRefund, fetchRefunds, refundsKey, removeRefund, restoreRefund, skipRefundMails, TRADE_KEY } from "../../lib/stockApi.ts";
import { AmountCurrencyInput } from "../AmountCurrencyInput.tsx";
import { MailLinks } from "../MailLinks.tsx";
import type { TradeActions } from "./useTrade.tsx";

type Act = Pick<TradeActions, "act">;
const pieceName = (u: { name: string; seq: number; of: number }) => `${u.name}${u.of > 1 ? ` 第 ${u.seq} / ${u.of} 件` : ""}`;

export function RefundBox({ orderId, units: all, trade }: { orderId: string; units: StockUnitView[]; trade: Act }) {
  const units = refundable(all);
  const q = useQuery({ queryKey: refundsKey(orderId), queryFn: () => fetchRefunds(orderId), staleTime: 30_000 });
  const refunds = q.data?.refunds ?? [];
  const hints = q.data?.mails ?? [];
  const { mails } = useMailRefs({ mails: hints.map((h) => h.mailIds[0]!) });
  /** true = 自己填；是一封信的，照信先填好 */
  const [adding, setAdding] = useState<RefundHint | boolean>(false);
  const [dropping, setDropping] = useState(false);

  async function drop(r: RefundView) {
    setDropping(true);
    const back = r.units.filter((u) => u.sentBack).length;
    await trade.act(() => removeRefund(orderId, r.ids), `已删除这笔退款${back ? `。退回去的 ${back} 件还是「已出库」，货其实还在的，点开那一件选「撤销出库」` : ""}`, () => ({ run: () => restoreRefund(orderId, r.ids), done: "已放回这笔退款" }));
    setDropping(false);
  }

  if (!units.length && !refunds.length) return null;
  return (
    <div className="refund-box">
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
      {refunds.map((r) => (
        <p key={r.ids[0]} className="cost-row">
          <span>退款 <b>{costText(r)}</b></span>
          <small>{[r.day, r.units.length < units.length || units.length > 1 ? (r.units.length === 1 ? pieceName(r.units[0]!) : `${r.units.length} 件`) : "", r.units.some((u) => u.sentBack) ? "货已退回" : "", r.note].filter(Boolean).join(" · ")}</small>
          <button type="button" className="fwd-link" disabled={dropping} onClick={() => void drop(r)}>删除</button>
        </p>
      ))}
      {adding ? (
        <RefundForm orderId={orderId} units={units} refunds={refunds} hint={adding === true ? undefined : adding} trade={trade} onClose={() => setAdding(false)} />
      ) : hints.map((h) => (
        <div key={h.mailIds[0]} className="refund-hint">
          <p><b>{hintMoney(h)}</b> {hintSaid(h)}</p>
          <small>{[`${h.day} 来信`, h.reason].filter(Boolean).join(" · ")}</small>
          <MailLinks mail={mails[h.mailIds[0]!]} />
          <div className="refund-hint-actions">
            <button type="button" className="btn-secondary btn-sm" onClick={() => setAdding(h)}>照信记</button>
            <button type="button" className="fwd-link" onClick={() => void skipHint(trade, h)}>不用记</button>
          </div>
        </div>
      ))}
      {adding ? null : units.length ? (
        <button type="button" className="detail-leg-add" onClick={() => setAdding(true)}>＋ 记一笔退款</button>
      ) : null}
    </div>
  );
}

/** 这封退款信不用记，10 秒内能撤销 */
export const skipHint = (trade: Act, h: RefundHint) => trade.act(() => skipRefundMails(h.mailIds, true), "这笔退款不再提示", () => ({ run: () => skipRefundMails(h.mailIds, false), done: "已放回来" }));

export function RefundForm({ orderId, units, refunds, hint, trade, onClose }: { orderId: string; units: StockUnitView[]; refunds: RefundView[]; /** 照这封信先填好 */ hint?: RefundHint; trade: Act; onClose: () => void }) {
  const [start] = useState(() => (hint ? startFromMail(hint, units) : { amount: "", currency: refundCurrency(units), day: todayBeijing(), note: "", picked: units.map((u) => u.id), back: null }));
  const [amount, setAmount] = useState(start.amount);
  const [currency, setCurrency] = useState(start.currency);
  const [day, setDay] = useState(start.day);
  const [note, setNote] = useState(start.note);
  const [ticked, setPicked] = useState<string[]>(start.picked);
  // 填到一半件数改少了：没有了的那件不算
  const picked = ticked.filter((id) => units.some((u) => u.id === id));
  const [back, setBack] = useState<boolean | null>(start.back);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const client = useQueryClient();
  const full = fullRefund(units, picked, currency, refunds);

  async function submit() {
    const typed = parseAmountText(amount)?.amount ?? amount;
    const bad = refundProblem({ amount: typed, currency, day, unitIds: picked, back });
    if (bad) return setError(bad);
    setBusy(true);
    setError("");
    let why = "";
    const ok = await trade.act(
      () => addRefund(orderId, { amount: typed, currency, paidDay: day, note: note.trim(), unitIds: picked, back: back!, mailIds: hint?.mailIds }).catch((e: Error) => { why = e.message; throw e; }),
      back ? "已记下退款，退回去的货从库存去掉了" : "已记下退款，成本跟着减了",
      (r) => ({ run: () => removeRefund(orderId, r.ids, r.out), done: "已撤销这笔退款" }),
    );
    if (ok) return onClose();
    setError(why);
    setBusy(false);
    // 多半是别处改过这一单：重新读，填的都留着
    void client.invalidateQueries({ queryKey: TRADE_KEY });
  }

  return (
    <form className="refund-form" aria-label="记一笔退款" onChange={() => setError("")} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <AmountCurrencyInput id="refund-amount" label="退款金额" amount={amount} currency={currency} autoFocus={!hint} onChange={(v) => { setAmount(v.amount); setCurrency(v.currency); }} />
      {full ? <button type="button" className="fwd-link refund-full" onClick={() => { setAmount(full); setError(""); }}>全退：填 {full} {currency}</button> : null}
      {units.length > 1 ? (
        <fieldset className="refund-wide">
          <legend>退的是哪几件</legend>
          {units.map((u) => (
            <label key={u.id} className="refund-pick">
              <input type="checkbox" checked={picked.includes(u.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, u.id] : p.filter((id) => id !== u.id)))} />
              <span>{pieceName(u)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <fieldset className="refund-wide">
        <legend>货退回去了吗</legend>
        <div className="wh-seg">
          <button type="button" aria-pressed={back === true} onClick={() => { setBack(true); setError(""); }}>退回去了</button>
          <button type="button" aria-pressed={back === false} onClick={() => { setBack(false); setError(""); }}>还在，只退了钱</button>
        </div>
        <p className="field-hint">{back ? "这几件会从库存里去掉，记成「退回商家」，之后能撤销。" : back === false ? "货照旧在库存里，成本减去退款。" : "货退回去的，会一起从库存里去掉。"}</p>
      </fieldset>
      <label className="field"><span>到账日期</span><input type="date" value={day} max={todayBeijing()} onChange={(e) => setDay(e.target.value)} /></label>
      <label className="field"><span>备注（可不填）</span><input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>
      {error ? <p className="form-msg form-msg-error refund-wide" role="alert">{error}</p> : null}
      <div className="cost-form-actions refund-wide">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="btn-primary btn-sm" disabled={busy}>{busy ? "保存中…" : "保存"}</button>
      </div>
    </form>
  );
}
