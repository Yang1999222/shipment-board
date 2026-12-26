/** v3.9 一张单收到过的信：先给建单的那封（没有就是最早的），其余的点开再看。没有信就什么都不显示。 */
import { useState, type ReactNode } from "react";
import type { MailRef } from "../../shared/contracts/mailRef.ts";
import { senderParts } from "../../shared/domain/mailLinks.ts";
import { hideLinks } from "../../shared/domain/needsAction.ts";
import { leadMail } from "../lib/mailRefs.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";
import { MailLinks } from "./MailLinks.tsx";

export function OrderMails({ mails, wrap = (list) => list }: {
  mails: readonly MailRef[] | undefined;
  /** 有信时外面套的卡片、标题；没有信就不出现 */
  wrap?: (list: ReactNode) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const lead = leadMail(mails);
  if (!mails || !lead) return null;
  const rest = mails.filter((m) => m !== lead);
  return wrap(
    <span className="order-mails">
      {[lead, ...(open ? rest : [])].map((m) => (
        <span key={m.id}>
          <b>{hideLinks(m.subject) || "没有标题的信"}</b>
          <small>{[m.made && "这一单是它建的", m.named && "信里写着这个单号", shanghaiMinute(Date.parse(m.at)), senderParts(m.sender)?.address].filter(Boolean).join(" · ")}</small>
          <MailLinks mail={m} />
        </span>
      ))}
      {rest.length ? <button type="button" className="mail-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "收起" : `另外 ${rest.length} 封`}</button> : null}
    </span>,
  );
}
