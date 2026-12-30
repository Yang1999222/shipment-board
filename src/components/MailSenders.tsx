/** 设置 →「数据接入」：记住的发件人（v3.15.0）。在「收到的邮件」里点「以后这个发件人都这样」记下的，这里能取消。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { MailSenderRule } from "../../shared/contracts/mailInbox.ts";
import { fetchMailSenders, forgetMailSender, MAIL_SENDERS_KEY } from "../lib/mailInboxApi.ts";
import { SENDER_RULE_TEXT } from "../lib/mailInboxView.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";

export function MailSenders() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: MAIL_SENDERS_KEY, queryFn: fetchMailSenders });
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const forget = async ({ address }: MailSenderRule) => {
    setBusy(address);
    setResult(null);
    try {
      setResult({ tone: "ok", text: (await forgetMailSender(address)).said });
      await qc.invalidateQueries({ queryKey: MAIL_SENDERS_KEY });
    } catch (e) {
      setResult({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="mail-set">
      <div className="mail-set-head">
        <b>记住的发件人</b>
        <span className="mail-set-count">{q.data?.length ? `${q.data.length} 个` : ""}</span>
      </div>
      {result ? <p className="mail-set-msg" data-tone={result.tone} role="status">{result.text}</p> : null}
      {q.error ? <p className="field-hint">读不出记住的发件人：{q.error.message}</p> : null}
      {q.data?.length ? (
        <ul className="mail-set-list" aria-label="记住的发件人">
          {q.data.map((s) => (
            <li key={s.address}>
              <div className="mail-set-row">
                <span className="mail-set-who"><b>{s.address}</b><small>都当「{SENDER_RULE_TEXT[s.rule]}」 · {shanghaiMinute(Date.parse(s.at)).slice(0, 10)} 记的</small></span>
                <span className="mail-set-row-actions">
                  <button type="button" className="mail-set-link" disabled={Boolean(busy)} aria-label={`取消：${s.address}`} onClick={() => void forget(s)}>{busy === s.address ? "取消中…" : "取消"}</button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : q.data ? <p className="field-hint">还没有。在「收到的邮件」里点「以后这个发件人都这样」，就记在这里。</p> : null}
      {q.data?.length ? <p className="field-hint">记成「没用」的，信里写着看板里已有的订单号、运单号时照样认。</p> : null}
    </div>
  );
}
