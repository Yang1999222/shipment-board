/** 按邮件核对：件数、商品、金额和邮件里写的对不上的订单，点了才改。信里写的比单上同名几行少的，只叫人看一眼。 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { MailFix } from "../../../shared/contracts/stock.ts";
import { fetchMailFixes, lookText, MAIL_CHECK_KEY, resolveMailFixes } from "../../lib/stockApi.ts";
import { useMailRefs } from "../../lib/mailRefs.ts";
import { OrderMails } from "../OrderMails.tsx";
import { Drawer, Thumb } from "./parts.tsx";

const useMailFixes = (enabled = true) => useQuery({ queryKey: MAIL_CHECK_KEY, queryFn: fetchMailFixes, enabled, staleTime: 60_000 });

/** 有对不上的才出现的一行提示。 */
export function MailCheckNotice({ onOpen, enabled = true }: { onOpen: () => void; enabled?: boolean }) {
  const n = useMailFixes(enabled).data?.length ?? 0;
  if (!n) return null;
  return (
    <div className="trade-panel trade-notice" role="status">
      <p><strong>{n} 单和邮件里写的对不上</strong><span>件数记错、少记了商品，或者金额没填、少记了。看过再改，库存和占用资金会跟着变。</span></p>
      <button type="button" className="btn-secondary" onClick={onOpen}>去核对</button>
    </div>
  );
}

/** 能按邮件改的；别的只是叫人看一眼 */
const canFix = (f: MailFix) => f.lines.length > 0 || f.amount != null;
const plain = (amount: string) => Number(amount).toLocaleString("zh-CN");
const money = (amount: string, currency: string) => `${plain(amount)} ${currency}`;

export function MailCheckDrawer({ onClose, onDone, onKept, onOpenOrder }: {
  onClose: () => void;
  onDone: (message: string) => void;
  /** 点过「不用改」「就是这样」：别处的个数也要跟着变 */
  onKept?: () => void;
  onOpenOrder?: (orderId: string) => void;
}) {
  const q = useMailFixes();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fixes = q.data ?? [];
  const { orders: mailsOf } = useMailRefs({ orders: fixes.map((f) => f.orderId) });
  const picked = fixes.filter((f) => canFix(f) && !off.has(f.orderId)).map((f) => f.orderId);
  const send = async (body: { apply: string[] } | { keep: string[] }, done: (n: number) => void) => {
    setBusy(true);
    setError("");
    try {
      done((await resolveMailFixes(body)).changed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) => setOff((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Drawer
      title="按邮件核对"
      onClose={onClose}
      busy={busy}
      foot={<button type="button" className="btn-primary" disabled={busy || !picked.length} onClick={() => void send({ apply: picked }, (n) => onDone(`已按邮件改好 ${n} 单`))}>按邮件改 {picked.length} 单</button>}
    >
      <div className="trade-form">
        <p className="od-muted">件数和少记的商品只查自动收邮件建的单；金额只补没填的，和自动建单时只记了商品价、漏了税和运费的；你自己填过的不会列出来。信里写的比单上同名几行加起来少的，只提一句，不会自动减。每单改了什么会记在操作记录里。</p>
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        <ul className="trade-picked" aria-label="和邮件对不上的订单">
          {fixes.map((f) => (
            <li key={f.orderId} className="trade-fix">
              {canFix(f) ? <input type="checkbox" className="ledger-check" checked={!off.has(f.orderId)} disabled={busy} onChange={() => toggle(f.orderId)} aria-label={`按邮件改 ${f.name}`} /> : null}
              <Thumb src={null} name={f.name} />
              <span>
                <strong>{f.name || "没有商品名"}</strong>
                <small>{[f.platform, f.orderNo].filter(Boolean).join(" · ")}</small>
                {changesOf(f).map((c) => <small key={c.what} className="trade-fix-line"><em>{c.what}</em>{c.from ? <><s>{c.from}</s> → </> : null}<b>{c.to}</b></small>)}
                {(f.looks ?? []).map((l) => <small key={`看 ${l.name}`} className="trade-fix-line">{lookText(l, canFix(f) || f.looks!.length > 1)}</small>)}
                {f.looks?.length && onOpenOrder ? <button type="button" className="od-link trade-fix-open" disabled={busy} onClick={() => onOpenOrder(f.orderId)}>打开这张单</button> : null}
                <OrderMails mails={mailsOf[f.orderId]} />
              </span>
              <button type="button" className="od-link" disabled={busy} onClick={() => void send({ keep: [f.orderId] }, () => { onKept?.(); void q.refetch(); })}>{canFix(f) ? "不用改" : "就是这样"}</button>
            </li>
          ))}
        </ul>
        {q.data && !fixes.length ? <p className="od-muted">都对上了。</p> : null}
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </div>
    </Drawer>
  );
}

function changesOf(f: MailFix): { what: string; from?: string; to: string }[] {
  // 标题写的是单里第一样；改的是别的一样，要写明是哪样
  const named = (name: string) => f.lines.length > 1 || name !== f.name;
  return [
    ...f.lines.map((l) => (l.from == null ? { what: "少记了", to: `${l.name} × ${l.to}` } : { what: named(l.name) ? `${l.name.slice(0, 20)} 件数` : "件数", from: `${l.from} 件`, to: `${l.to} 件` })),
    ...(f.amount ? [{ what: f.amount.what ? `金额（${f.amount.what}）` : "金额", from: f.amount.from == null ? "没填" : plain(f.amount.from), to: money(f.amount.amount, f.amount.currency) }] : []),
  ];
}
