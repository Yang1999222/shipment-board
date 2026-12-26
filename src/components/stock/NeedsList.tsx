/**
 * 「要你办的」：转运商、快递来信要资料、凭证、税费的，和包裹轨迹写着在等证件的。一个编号、一个包裹一行。
 * 这类信最容易被冒充：不放信里的链接，也不给「去上传」的按钮，只说从哪里进去办。
 */
import { useState } from "react";
import type { TodoItem } from "../../../shared/contracts/stock.ts";
import { NEEDS_SAFETY } from "../../../shared/domain/needsAction.ts";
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
  const finish = async (id: string, ids: string[]) => {
    setBusy(id);
    await trade.act(() => needsDone(ids), "收起来了。同一个编号再来新的信，会重新出现", (r) => (r.ids.length ? { run: () => needsUndo(r.ids), done: "放回来了" } : null));
    setBusy(null);
  };
  return (
    <>
      <p className="home-needs-tip">{items.some((t) => t.mail) ? NEEDS_SAFETY : "从快递官网或 App 进去办"}。</p>
      <ul className="home-todos">
        {items.map((t) => {
          // 轨迹写着在等的，不是信：没有「看信」「办好了」，轨迹变了自己消失
          if (!t.mail) {
            return (
              <li key={t.packageId} className="home-need">
                <span className="home-need-text"><strong>{t.title}</strong><small>{t.detail}</small></span>
                {onOpenShipment ? <span className="home-need-act"><button type="button" className="btn-secondary btn-sm" aria-label={`打开运单：${t.title}，${t.detail}`} onClick={() => onOpenShipment(t.orderId!, t.packageId)}>打开运单</button></span> : null}
              </li>
            );
          }
          const ids = t.mail.reviewIds;
          const id = ids[0]!;
          return (
            <li key={id} className="home-need">
              <span className="home-need-text">
                <strong>{t.title}</strong>
                <small>{t.detail}</small>
                {t.mail.warning ? <small className="home-need-warn">{t.mail.warning}</small> : null}
                <MailLinks mail={mails[t.mail.mailId ?? ""]} />
              </span>
              <span className="home-need-act">
                <button type="button" className="btn-secondary btn-sm" disabled={busy !== null} aria-label={`办好了：${t.title}，${t.detail}`} onClick={() => void finish(id, ids)}>{busy === id ? "在收…" : "办好了"}</button>
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
