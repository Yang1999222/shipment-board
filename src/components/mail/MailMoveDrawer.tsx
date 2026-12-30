/** 「认错了」：给一封信选对的订单（v3.15.0）。归过去以后，原来那单被这封信改过什么列出来，改不改回由人定。 */
import { useMemo, useState } from "react";
import type { MailMoved, MailRow } from "../../../shared/contracts/mailInbox.ts";
import { moveMail } from "../../lib/mailInboxApi.ts";
import { leftToCheck, mailOrderOptions, mailTitle } from "../../lib/mailInboxView.ts";
import type { ApiOrder } from "../../lib/ordersApi.ts";
import { SearchPick } from "../SearchPick.tsx";
import { Drawer } from "../stock/parts.tsx";

export function MailMoveDrawer({ mail, why, orders, onMoved, onOpenOrder, onClose }: {
  mail: MailRow;
  /** 从「这封有用」来的：邮箱里没有这封了、或者登不上邮箱 */
  why?: string;
  orders: readonly ApiOrder[];
  onMoved: (orderId: string, result: MailMoved) => void;
  onOpenOrder: (orderId: string) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<MailMoved | null>(null);
  const options = useMemo(() => mailOrderOptions(orders, mail.orders.map((o) => o.id)), [orders, mail.orders]);
  const title = mailTitle(mail);

  if (done) {
    return (
      <Drawer title="归过去了" sub={title} onClose={onClose} foot={<button type="button" className="btn-primary" onClick={onClose}>知道了</button>}>
        <MailMovedLeft result={done} onOpenOrder={onOpenOrder} />
      </Drawer>
    );
  }
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await moveMail(mail.ref.id, picked[0]!);
      onMoved(picked[0]!, r);
      if (leftToCheck(r.left)) setDone(r);
      else onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer
      title={mail.orders.length ? "认错了，选对的那一单" : "这封信是哪一单的"}
      sub={title}
      onClose={onClose}
      busy={busy}
      error={error}
      foot={
        <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" disabled={busy || !picked.length} onClick={() => void save()}>{busy ? "正在归过去…" : "归到这一单"}</button>
        </>
      }
    >
      <div className="trade-form mail-move">
        {why ? <p className="form-msg form-msg-warn" role="status">{why}</p> : null}
        {mail.orders.length ? <p>现在归在：{mail.orders.map((o) => [o.name, o.no].filter(Boolean).join(" · ")).join("、")}</p> : null}
        <SearchPick label="归到哪一单" placeholder="搜订单号、商品名、运单号" options={options} selected={picked} onChange={setPicked} disabled={busy} />
        <p className="field-hint">归过去以后，再读这封信也不会归回来。</p>
      </div>
    </Drawer>
  );
}

/** 原来那几单被这封信改过什么 */
export function MailMovedLeft({ result, onOpenOrder }: { result: MailMoved; onOpenOrder: (orderId: string) => void }) {
  return (
    <div className="trade-form mail-move">
      <p className="form-msg form-msg-ok" role="status">{result.said}</p>
      <p>原来那一单，看板没有自动改回。这封信当时改过什么写在下面，要改就打开它自己改。</p>
      {result.left.map((o) => (
        <section key={o.orderId} className="mail-left">
          <button type="button" className="od-link" title="打开这一单" onClick={() => onOpenOrder(o.orderId)}>{o.name}</button>
          {o.lines.length ? <ul>{o.lines.map((l, i) => <li key={i}>{l}</li>)}</ul> : o.sure ? <p>当时没改到东西。</p> : null}
          {o.sure ? null : <p className="form-msg form-msg-warn">{o.lines.length ? "没记全，可能不止这些，请打开那一单看一眼。" : "这封信当时改过什么没有记下来，请打开那一单看一眼。"}</p>}
        </section>
      ))}
    </div>
  );
}
