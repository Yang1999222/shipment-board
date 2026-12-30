/** 清单上面那一条（v3.15.0）：没勾时是「全选」，勾了就地换成几封一起标的按钮，下面的信不跳。 */
import { useState, type ReactNode } from "react";
import type { MailMark, MailRow } from "../../../shared/contracts/mailInbox.ts";
import { MAIL_MARK_BATCH, MAIL_MARK_TEXT, MAIL_MARKS } from "../../../shared/domain/mailInbox.ts";
import type { MailActions } from "../../lib/mailActions.ts";
import { MailNote } from "./MailItem.tsx";

export function MailTools({ mails, chosen, busy, act, onPick, children }: {
  /** 列出来的这些；空的 = 不给勾 */
  mails: readonly MailRow[];
  chosen: readonly MailRow[];
  busy: boolean;
  act: Pick<MailActions, "mark">;
  /** 勾上这几封，空的 = 都放下 */
  onPick: (ids: string[]) => void;
  /** 「以后这个发件人都这样」 */
  children?: ReactNode;
}) {
  const [noting, setNoting] = useState(false);
  if (!mails.length && !children) return null;
  const n = chosen.length;
  const all = `全选这 ${mails.length} 封`;
  const drop = () => {
    setNoting(false);
    onPick([]);
  };
  const mark = async (m: MailMark | null) => {
    if (await act.mark(chosen, { mark: m })) drop();
  };
  return (
    <div className="mail-tools" role="group" aria-label="对选中的信" data-on={n > 0 || Boolean(children) || undefined}>
      {mails.length ? (
        <label className="mail-all">
          <input type="checkbox" className="ledger-check" aria-label={all} checked={n === mails.length} onChange={(e) => (e.target.checked ? onPick(mails.map((m) => m.ref.id)) : drop())} />
          {n ? <strong>已选 {n} 封</strong> : all}
        </label>
      ) : null}
      {n > MAIL_MARK_BATCH ? <span>一次最多标 {MAIL_MARK_BATCH} 封，去掉几封再点</span> : n ? (
        <>
          {MAIL_MARKS.map((k) => <button key={k} type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void mark(k)}>{MAIL_MARK_TEXT[k]}</button>)}
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void mark(null)}>去掉标记</button>
          <button type="button" className="btn-ghost btn-sm" aria-expanded={noting} disabled={busy} onClick={() => setNoting((v) => !v)}>写备注</button>
        </>
      ) : null}
      {n ? <button type="button" className="od-link" onClick={drop}>取消选择</button> : null}
      {noting && n && n <= MAIL_MARK_BATCH ? <MailNote mails={chosen} act={act} onClose={() => setNoting(false)} /> : null}
      {children}
    </div>
  );
}
