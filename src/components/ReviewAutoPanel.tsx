/** 系统自己收好的信（最近 30 天）：并进已有单的、按轨迹收掉的。默认收着，想核对时翻开看。没单号没放进队列的只写几封，到「收到的邮件」里看（v3.15.0）。 */
import { useQuery } from "@tanstack/react-query";
import type { MailTarget } from "../lib/mailNav.ts";
import { fetchReviewAuto } from "../lib/reviewApi.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";

export function ReviewAutoPanel({ stamp, onOpenOrder, onOpenMail }: { /** 队列变了就重新拿 */ stamp: number; onOpenOrder?: (info: { orderId: string; packageId?: string }) => void; onOpenMail?: (target: MailTarget) => void }) {
  const q = useQuery({ queryKey: ["review-auto", stamp], queryFn: fetchReviewAuto, placeholderData: (old) => old });
  const d = q.data;
  const total = d ? d.linked.total + d.settled.total + d.skipped.total : 0;
  if (!d || !total) return null;
  const more = (g: { total: number; items: unknown[] }) => (g.total > g.items.length ? <li className="field-hint">只列最近 {g.items.length} 封，一共 {g.total} 封</li> : null);
  const when = (at: string) => shanghaiMinute(Date.parse(at));
  const left = `最近 ${d.days} 天有 ${d.skipped.total} 封信里没有单号，没放进来。`;
  const open = (m: { orderId: string; packageId: string }) => (onOpenOrder && m.orderId ? <button type="button" className="od-link" onClick={() => onOpenOrder({ orderId: m.orderId, packageId: m.packageId || undefined })}>看运单</button> : null);
  return (
    <details className="review-auto">
      <summary>最近 {d.days} 天自动收好 {total} 封</summary>
      {d.linked.total ? (
        <section>
          <h3>单号已经在看板里，并进去了（{d.linked.total}）</h3>
          <ul>
            {d.linked.items.map((m, i) => (
              <li key={i}><span>{m.subject}</span><small>{when(m.at)}</small>{open(m)}</li>
            ))}
            {more(d.linked)}
          </ul>
        </section>
      ) : null}
      {d.settled.total ? (
        <section>
          <h3>要你办的，轨迹写着已经办好（{d.settled.total}）</h3>
          <ul>
            {d.settled.items.map((m, i) => (
              <li key={i}><span>{m.subject}</span><small>{when(m.at)} · {m.why}</small>{open(m)}</li>
            ))}
            {more(d.settled)}
          </ul>
        </section>
      ) : null}
      {d.skipped.total ? (
        <p>{onOpenMail ? <button type="button" className="od-link" onClick={() => onOpenMail({ state: "missed" })}>{left}去「收到的邮件」里看没认出来的</button> : left}</p>
      ) : null}
    </details>
  );
}
