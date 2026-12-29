/** 退款信里写着、还没记的钱（v3.14.0）：一笔一行，点「照信记」就在这里核对、保存。 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { MailRef } from "../../../shared/contracts/mailRef.ts";
import type { RefundHint } from "../../../shared/contracts/refundMail.ts";
import type { StockQuery } from "../../../shared/contracts/stock.ts";
import { useMailRefs } from "../../lib/mailRefs.ts";
import { hintMoney, hintSaid, refundable } from "../../lib/refundForm.ts";
import { fetchRefundMails, fetchRefunds, fetchStock, REFUND_MAILS_KEY, refundsKey, stockKey } from "../../lib/stockApi.ts";
import { MailLinks } from "../MailLinks.tsx";
import { Drawer } from "../stock/parts.tsx";
import { RefundForm, skipHint } from "../stock/RefundBox.tsx";
import type { TradeActions } from "../stock/useTrade.tsx";

export function RefundMailDrawer({ trade, onClose, onOpenShipment }: { trade: Pick<TradeActions, "act">; onClose: () => void; onOpenShipment: (orderId: string) => void }) {
  const q = useQuery({ queryKey: REFUND_MAILS_KEY, queryFn: fetchRefundMails });
  const [open, setOpen] = useState<RefundHint | null>(null);
  const found = q.data ?? [];
  // 正填着的那笔别处记过了、又来了一封说它的信，填的都还在
  const shown = open && !found.some((h) => sameHint(h, open)) ? [open, ...found] : found;
  // 到账了的在前
  const items = [...shown].sort((a, b) => Number(b.done) - Number(a.done));
  const { mails } = useMailRefs({ mails: items.map((h) => h.mailIds[0]!) });
  const done = items.filter((h) => h.done).length;
  return (
    <Drawer title="退款信里的钱" sub={items.length ? <span>{done} 笔可以记{items.length > done ? `，${items.length - done} 笔还没到账` : ""}</span> : undefined} onClose={onClose}>
      <div className="trade-form">
        <p className="od-muted">这些钱是从退款信里读出来的，不会自己记账。点「照信记」，核对金额和退的是哪几件，保存后成本才跟着减。</p>
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在找退款信…</p> : null}
        <ul className="trade-picked" aria-label="退款信里的钱">
          {items.map((h) => (
            <HintRow key={(open && sameHint(h, open) ? open : h).mailIds[0]} hint={h} mail={mails[h.mailIds[0]!]} open={Boolean(open && sameHint(h, open))} trade={trade} onOpen={(on) => setOpen(on ? h : null)} onOpenShipment={onOpenShipment} />
          ))}
        </ul>
        {q.data && !items.length ? <p className="trade-empty">没有要记的退款。</p> : null}
      </div>
    </Drawer>
  );
}

/** 又来一封信，还是这一笔 */
const sameHint = (a: RefundHint, b: RefundHint) => a.mailIds.some((id) => b.mailIds.includes(id));

function HintRow({ hint: h, mail, open, trade, onOpen, onOpenShipment }: { hint: RefundHint; mail: MailRef | undefined; open: boolean; trade: Pick<TradeActions, "act">; onOpen: (on: boolean) => void; onOpenShipment: (orderId: string) => void }) {
  return (
    <li className="refund-mail-row">
      <span>
        <button type="button" className="od-link refund-mail-name" title="打开这一单" onClick={() => onOpenShipment(h.orderId)}>{h.name}</button>
        <small>{[h.platform, h.orderNo, `${h.day} 来信`].filter(Boolean).join(" · ")}</small>
        <small className="fee-line"><i className="trade-chip" data-tone={h.done ? undefined : "warn"}>{h.done ? "已退" : "还没到账"}</i><b>{hintMoney(h)}</b>{h.reason}</small>
        <MailLinks mail={mail} />
      </span>
      {open ? null : (
        <div className="refund-hint-actions">
          <button type="button" className="btn-secondary btn-sm" title={hintSaid(h)} onClick={() => onOpen(true)}>照信记</button>
          <button type="button" className="od-link" aria-label={`不用记：${h.name}`} onClick={() => void skipHint(trade, h)}>不用记</button>
        </div>
      )}
      {open ? <HintForm hint={h} trade={trade} onClose={() => onOpen(false)} /> : null}
    </li>
  );
}

function HintForm({ hint: h, trade, onClose }: { hint: RefundHint; trade: Pick<TradeActions, "act">; onClose: () => void }) {
  const ask: StockQuery = { order: h.orderId, status: "all", size: 200 };
  const units = useQuery({ queryKey: stockKey(ask), queryFn: () => fetchStock(ask) });
  const had = useQuery({ queryKey: refundsKey(h.orderId), queryFn: () => fetchRefunds(h.orderId) });
  // 读到过就一直给表单：断网时重新读不到，填的不能跟着没
  if (!units.data || !had.data) {
    const error = units.error ?? had.error;
    return error ? <p className="form-msg form-msg-error" role="alert">{(error as Error).message}</p> : <p className="field-hint">正在读这一单…</p>;
  }
  return <RefundForm orderId={h.orderId} units={refundable(units.data.units)} refunds={had.data.refunds} hint={h} trade={trade} onClose={onClose} />;
}
