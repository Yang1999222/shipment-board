/**
 * 「要你办的」：转运商、快递来信要资料、凭证、税费。一个编号一行。
 * 这类信最容易被冒充：不放信里的链接，也不给「去上传」的按钮，只说从哪里进去办。
 */
import { useState } from "react";
import type { TodoItem } from "../../../shared/contracts/stock.ts";
import { NEEDS_SAFETY } from "../../../shared/domain/needsAction.ts";
import { useMailRefs } from "../../lib/mailRefs.ts";
import { needsDone } from "../../lib/reviewApi.ts";
import { MailLinks } from "../MailLinks.tsx";
import type { TradeActions } from "./useTrade.tsx";

export function NeedsList({ items, trade }: { items: readonly TodoItem[]; trade: TradeActions }) {
  const [busy, setBusy] = useState<string | null>(null);
  const { mails } = useMailRefs({ mails: items.map((t) => t.mail?.mailId) });
  if (!items.length) return null;
  const finish = async (id: string, ids: string[]) => {
    setBusy(id);
    await trade.act(() => needsDone(ids), "收起来了。同一个编号再来新的信，会重新出现");
    setBusy(null);
  };
  return (
    <>
      <p className="home-needs-tip">{NEEDS_SAFETY}。</p>
      <ul className="home-todos">
        {items.map((t) => {
          const ids = t.mail?.reviewIds ?? [];
          const id = ids[0] ?? t.title;
          return (
            <li key={id} className="home-need">
              <span className="home-need-text">
                <strong>{t.title}</strong>
                <small>{t.detail}</small>
                {t.mail?.warning ? <small className="home-need-warn">{t.mail.warning}</small> : null}
                <MailLinks mail={mails[t.mail?.mailId ?? ""]} />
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
