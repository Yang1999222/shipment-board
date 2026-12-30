/**
 * 「要你办的」：转运商、快递来信要资料、凭证、税费的，和包裹轨迹写着在等收件人办的（交证件、去申报、去缴税）。一个编号、一个包裹一行。
 * 这类信最容易被冒充：不放信里的链接，也不给「去上传」的按钮，只说从哪里进去办。
 */
import { useState } from "react";
import type { TodoItem } from "../../../shared/contracts/stock.ts";
import { NEEDS_BY_TRACK, NEEDS_SAFETY } from "../../../shared/domain/needsAction.ts";
import { useMailRefs } from "../../lib/mailRefs.ts";
import { needsDone, needsUndo } from "../../lib/reviewApi.ts";
import { MailLinks } from "../MailLinks.tsx";
import type { TradeActions } from "./useTrade.tsx";

export function NeedsList({ items, trade, onOpenShipment }: {
  items: readonly TodoItem[];
  trade: TradeActions;
  onOpenShipment?: (orderId: string, packageId?: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const { mails } = useMailRefs({ mails: items.map((t) => t.mail?.mailId) });
  if (!items.length) return null;
  const finish = async (id: string, { reviewIds: ids, left }: NonNullable<TodoItem["mail"]>) => {
    setBusy(id);
    await trade.act(() => needsDone(ids), left ? `信收起来了。轨迹写着的「${left}」还留着，快递更新了自己消失` : "收起来了。同一个编号再来新的信，会重新出现", (r) => (r.ids.length ? { run: () => needsUndo(r.ids), done: "放回来了" } : null));
    setBusy(null);
  };
  const open = (t: TodoItem) =>
    onOpenShipment && t.packageId ? <button type="button" className="btn-secondary btn-sm" aria-label={`打开运单：${t.title}，${t.detail}`} onClick={() => onOpenShipment(t.orderId!, t.packageId)}>打开运单</button> : null;
  const mailed = items.some((t) => t.mail);
  return (
    <>
      <p className="home-needs-tip">{mailed ? NEEDS_SAFETY : NEEDS_BY_TRACK}。{mailed && items.some((t) => !t.mail) ? "没有「办好了」的，办好以后等快递更新。" : ""}</p>
      <ul className="home-todos">
        {items.map((t) => {
          // 轨迹写着在等的，不是信：没有「看信」「办好了」，轨迹变了自己消失
          if (!t.mail) {
            return (
              <li key={t.packageId} className="home-need">
                <span className="home-need-text"><strong>{t.title}</strong><small>{t.detail}</small></span>
                {onOpenShipment ? <span className="home-need-act">{open(t)}</span> : null}
              </li>
            );
          }
          const { mail } = t;
          const id = mail.reviewIds[0]!;
          return (
            <li key={id} className="home-need">
              <span className="home-need-text">
                <strong>{t.title}</strong>
                <small>{t.detail}</small>
                {mail.warning ? <small className="home-need-warn">{mail.warning}</small> : null}
                <MailLinks mail={mails[mail.mailId]} />
              </span>
              <span className="home-need-act">
                {open(t)}
                <button type="button" className="btn-secondary btn-sm" disabled={busy !== null} aria-label={`办好了：${t.title}，${t.detail}`} onClick={() => void finish(id, mail)}>{busy === id ? "在收…" : "办好了"}</button>
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
