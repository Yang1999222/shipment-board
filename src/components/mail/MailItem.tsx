/** 「收到的邮件」里的一封（v3.15.0）：什么信、认没认出来、归到哪几单，最后一行是能点的。 */
import { useState, type ReactNode } from "react";
import type { MailRow, MailState } from "../../../shared/contracts/mailInbox.ts";
import { MAIL_MARK_TEXT, MAIL_MARKS, MAIL_NOTE_MAX, MAIL_STATE_TEXT } from "../../../shared/domain/mailInbox.ts";
import type { MailActions } from "../../lib/mailActions.ts";
import { mailFrom, mailTitle, nextMark } from "../../lib/mailInboxView.ts";
import { shanghaiMinute } from "../../lib/shanghaiTime.ts";
import { MailLinks } from "../MailLinks.tsx";

const TONE: Partial<Record<MailState, string>> = { known: "ok", review: "warn", missed: "warn", failed: "danger" };

export function MailItem({ mail: m, picked, busy, act, onPick, onMove, onOpenOrder, onOpenReview, children }: {
  mail: MailRow;
  picked: boolean;
  /** 这封正在改，做完之前按钮点不了 */
  busy: boolean;
  act: Pick<MailActions, "mark" | "readAgain">;
  onPick: () => void;
  onMove: () => void;
  onOpenOrder: (orderId: string) => void;
  onOpenReview: (reviewId: string) => void;
  /** 「以后这个发件人都这样」 */
  children?: ReactNode;
}) {
  const [noting, setNoting] = useState(false);
  const [reading, setReading] = useState(false);
  const title = mailTitle(m);
  /** 读屏名字带上是哪封信：一页几十个「认错了」，光听名字分不出 */
  const named = (what: string) => `${what}：${title}`;
  const again = m.state === "failed" ? "再读一次" : "这封有用";
  const move = m.orders.length ? "认错了" : "选是哪一单";
  const readAgain = async () => {
    setReading(true);
    await act.readAgain(m);
    setReading(false);
  };
  return (
    <li className="mail-item" aria-busy={busy || undefined}>
      <label className="pick-hit"><input type="checkbox" className="ledger-check" aria-label={named("选中")} checked={picked} onChange={onPick} /></label>
      <div className="mail-item-main">
        <div className="mail-item-head"><b>{title}</b><time dateTime={m.ref.at}>{shanghaiMinute(Date.parse(m.ref.at))}</time></div>
        <small>{[mailFrom(m), m.mailbox].filter(Boolean).join(" · ")}</small>
        <p><i className="trade-chip" data-tone={TONE[m.state]}>{MAIL_STATE_TEXT[m.state]}</i>{m.why}</p>
        {m.orders.length ? (
          <p>{m.state === "known" && !m.can.move ? "提到" : "归到"}
            {m.orders.map((o) => {
              const name = [o.name, o.no].filter(Boolean).join(" · ");
              return o.gone ? <span key={o.id}>{name}</span> : <button key={o.id} type="button" className="od-link" title="打开这一单" onClick={() => onOpenOrder(o.id)}>{name}</button>;
            })}
          </p>
        ) : null}
        {m.note && !noting ? <p className="mail-item-note">备注：{m.note}</p> : null}
        <div className="mail-item-acts">
          <MailLinks mail={m.ref} />
          {m.reviewId ? <button type="button" className="btn-secondary btn-sm" aria-label={named("去核实")} onClick={() => onOpenReview(m.reviewId!)}>去核实</button> : null}
          {m.can.useful ? <button type="button" className="btn-secondary btn-sm" aria-label={named(again)} disabled={busy} title="回邮箱把这一封重读一遍" onClick={() => void readAgain()}>{reading ? "正在读…" : again}</button> : null}
          {m.can.move ? <button type="button" className="btn-secondary btn-sm" aria-label={named(move)} disabled={busy} onClick={onMove}>{move}</button> : null}
          <span className="wh-seg mail-marks" role="group" aria-label={named("标记")}>
            {MAIL_MARKS.map((k) => (
              <button key={k} type="button" aria-pressed={m.mark === k} aria-label={named(MAIL_MARK_TEXT[k])} disabled={busy} title={m.mark === k ? "再点一下就去掉" : undefined} onClick={() => void act.mark([m], { mark: nextMark(m.mark, k) })}>{MAIL_MARK_TEXT[k]}</button>
            ))}
          </span>
          {noting ? null : <button type="button" className="od-link" aria-label={named(m.note ? "改备注" : "写备注")} onClick={() => setNoting(true)}>{m.note ? "改备注" : "写备注"}</button>}
        </div>
        {noting ? <MailNote mails={[m]} act={act} onClose={() => setNoting(false)} /> : null}
        {children}
      </div>
    </li>
  );
}

/** 写一句备注；好几封一起写的是同一句，会换掉它们原来的 */
export function MailNote({ mails, act, onClose }: { mails: readonly MailRow[]; act: Pick<MailActions, "mark">; onClose: () => void }) {
  const [text, setText] = useState(mails.length === 1 ? mails[0]!.note : "");
  const [saving, setSaving] = useState(false);
  const many = mails.length > 1;
  const had = many ? mails.filter((m) => m.note).length : 0;
  const save = async () => {
    setSaving(true);
    if (await act.mark(mails, { note: text.trim() })) onClose();
    else setSaving(false);
  };
  return (
    <form className="mail-note" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="field">
        <span>{many ? `给这 ${mails.length} 封写同一句备注` : "备注"}</span>
        <input autoFocus maxLength={MAIL_NOTE_MAX} value={text} disabled={saving} placeholder="写给自己看的一句话" onChange={(e) => setText(e.target.value)} />
        {had ? <small>其中 {had} 封写过备注，会换成这一句</small> : null}
      </label>
      <button type="submit" className="btn-primary btn-sm" disabled={saving || (many && !text.trim())}>{saving ? "保存中…" : "保存备注"}</button>
      <button type="button" className="btn-ghost btn-sm" disabled={saving} onClick={onClose}>取消</button>
    </form>
  );
}
