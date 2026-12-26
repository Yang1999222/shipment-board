/** 转运商邮件里的费用：列出来看过，点了才记成转运费。 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ForwarderFee } from "../../../shared/contracts/forwarderFees.ts";
import type { MailRef } from "../../../shared/contracts/mailRef.ts";
import type { ForwarderMailKind } from "../../../shared/domain/forwarderMail.ts";
import { fetchForwarderFees, FORWARDER_FEES_KEY, resolveForwarderFees } from "../../lib/forwarderFeesApi.ts";
import { useMailRefs } from "../../lib/mailRefs.ts";
import { MailLinks } from "../MailLinks.tsx";
import { Drawer } from "../stock/parts.tsx";

const KIND: Record<ForwarderMailKind, string> = { arrived: "到仓", payable: "待付款", paid: "已付款", shipped: "已发出" };
/** 还没付款的、带提醒的（已经记过别的运费、同一个包裹又来了新的一封、信里有不认识的包裹），默认不勾，看过再勾 */
const sure = (f: ForwarderFee) => !f.reason && !f.note && f.kind !== "payable";

export function ForwarderFeeDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const q = useQuery({ queryKey: FORWARDER_FEES_KEY, queryFn: fetchForwarderFees });
  const [picks, setPicks] = useState<Readonly<Record<string, boolean>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const items = [...(q.data ?? [])].sort((a, b) => Number(Boolean(a.reason)) - Number(Boolean(b.reason)));
  const on = (f: ForwarderFee) => !f.reason && (picks[f.mailId] ?? sure(f));
  const picked = items.filter(on);
  const { mails } = useMailRefs({ mails: items.map((f) => f.mailId) });
  const ready = items.filter((f) => !f.reason).length;
  const send = async (body: { apply: string[] } | { skip: string[] }) => {
    setBusy(true);
    setError("");
    try {
      const r = await resolveForwarderFees(body);
      if (r.added) return onDone(`已记 ${r.added} 笔转运费`);
      await q.refetch();
    } catch (e) {
      setError((e as Error).message);
      void q.refetch();
    }
    setBusy(false);
  };
  return (
    <Drawer
      title="转运商邮件里的费用"
      sub={items.length ? <span>{ready} 笔可以记{items.length > ready ? `，${items.length - ready} 笔还对不上` : ""}</span> : undefined}
      onClose={onClose}
      busy={busy}
      foot={<button type="button" className="btn-primary" disabled={busy || !picked.length} onClick={() => void send({ apply: picked.map((f) => f.mailId) })}>{busy ? "正在记…" : picked.length ? `记 ${picked.length} 笔转运费` : "记成转运费"}</button>}
    >
      <div className="trade-form">
        <p className="od-muted">这些钱是从转运商的邮件里读出来的，不会自己记账。勾上再点下面的按钮，才记成转运费，算进货的成本；一箱有几件的，照原来的办法分摊。</p>
        {q.error ? <p className="form-msg form-msg-error" role="alert">{(q.error as Error).message}</p> : null}
        {q.isLoading ? <p className="field-hint">正在找转运商的邮件…</p> : null}
        <ul className="trade-picked" aria-label="转运商邮件里的费用">
          {items.map((f) => <FeeRow key={f.mailId} fee={f} mail={mails[f.mailId]} checked={on(f)} busy={busy} onToggle={() => setPicks((p) => ({ ...p, [f.mailId]: !on(f) }))} onSkip={() => void send({ skip: [f.mailId] })} />)}
        </ul>
        {q.data && !items.length ? <p className="trade-empty">没有要记的转运费。</p> : null}
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </div>
    </Drawer>
  );
}

function FeeRow({ fee: f, mail, checked, busy, onToggle, onSkip }: { fee: ForwarderFee; mail: MailRef | undefined; checked: boolean; busy: boolean; onToggle: () => void; onSkip: () => void }) {
  const name = f.name || f.subject || "没有标题的邮件";
  const why = `fee-why-${f.mailId}`;
  return (
    <li className="fee-row">
      {f.reason ? null : <input type="checkbox" className="ledger-check" checked={checked} disabled={busy} onChange={onToggle} aria-label={`记这笔转运费：${name}`} aria-describedby={f.note ? why : undefined} />}
      <span>
        <strong>{name}</strong>
        <small>{[f.forwarder, `${f.day} 来信`, f.weightText].filter(Boolean).join(" · ")}</small>
        {f.trackingNos.length ? <small>单号 {f.trackingNos.join("、")}</small> : null}
        <small className="fee-line"><i className="trade-chip" data-tone={f.kind === "payable" ? "warn" : undefined}>{KIND[f.kind]}</i>{f.amount ? <b>{Number(f.amount).toLocaleString("zh-CN")} {f.currency}</b> : null}</small>
        <MailLinks mail={mail} />
      </span>
      <button type="button" className="od-link" disabled={busy} onClick={onSkip} aria-label={`不用记：${name}`}>不用记</button>
      {f.reason || f.note ? <small id={why} className="fee-why">{f.reason ? `还不能记：${f.reason}` : f.note}</small> : null}
    </li>
  );
}
