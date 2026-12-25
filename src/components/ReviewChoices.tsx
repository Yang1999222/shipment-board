import type { ReviewAsk } from "../lib/reviewAsk.ts";
import { shanghaiMinute } from "../lib/shanghaiTime.ts";

/** 核实队列：可能是看板里的哪几张单，一张一个「是这一单」，不预选。 */
export function ReviewChoices({ ask, busy, onPick, onOpenOrder }: { ask: ReviewAsk; busy: boolean; onPick: (orderId: string) => void; onOpenOrder?: (info: { orderId: string }) => void }) {
  const only = ask.cancelling && ask.choices.length === 1;
  return (
    <section className="review-choices" aria-label="是哪一单">
      <p>{ask.head}</p>
      {ask.choices.length ? (
        <ul>
          {ask.choices.map((c) => (
            <li key={c.orderId}>
              <div>
                <span className="review-choice-name">
                  {onOpenOrder ? <button type="button" className="od-link mono" title="打开这一单" onClick={() => onOpenOrder({ orderId: c.orderId })}>{c.name}</button> : <strong className="mono">{c.name}</strong>}
                  <span className="trade-chip">{c.status}</span>
                </span>
                <small>{[c.goods.join("、") || "没有商品明细", c.orderedAt && `${shanghaiMinute(Date.parse(c.orderedAt)).slice(0, 10)} 下单`].filter(Boolean).join(" · ")}</small>
              </div>
              <button type="button" className="btn-secondary btn-sm" disabled={busy} aria-label={only ? undefined : `${c.name} 是这一单`} onClick={() => onPick(c.orderId)}>{only ? `取消 ${c.name} 这一单` : "是这一单"}</button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
