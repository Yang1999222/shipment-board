import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { COST_KIND_LABEL } from "../../shared/domain/costs.ts";
import { feeGoesTo } from "../../shared/domain/parcels.ts";
import { addCost, BOXES_KEY, fetchPackageCosts, packageCostsKey, removeCost, restoreCost } from "../lib/boxesApi.ts";
import { costText } from "../lib/costText.ts";
import { fetchParcels, PARCELS_KEY, parcelsKey } from "../lib/parcelsApi.ts";
import { TRADE_KEY } from "../lib/stockApi.ts";
import { CostForm } from "./CostForm.tsx";
import { undoToast, type Notify } from "./Toast.tsx";

/** v3 运单详情 · 后来的费用：补税、转运费。所在箱子的转运费也列出来（整箱金额，不分摊）。 */
export function PackageCostsCard({ packageId, orderId, onNotify }: { packageId: string; orderId?: string | null; onNotify?: Notify }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: packageCostsKey(packageId), queryFn: () => fetchPackageCosts(packageId), staleTime: 30_000 });
  // 和「包裹和商品」卡片读同一份：里面是哪几件还没选的，说清这笔钱先怎么分
  const parcels = useQuery({ queryKey: parcelsKey(orderId ?? ""), queryFn: () => fetchParcels(orderId!), staleTime: 30_000, enabled: Boolean(orderId) });
  const to = parcels.data ? feeGoesTo(parcels.data, packageId) : null;
  const [adding, setAdding] = useState(false);
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: packageCostsKey(packageId) }), qc.invalidateQueries({ queryKey: BOXES_KEY }), qc.invalidateQueries({ queryKey: TRADE_KEY }), qc.invalidateQueries({ queryKey: PARCELS_KEY })]);

  const [dropping, setDropping] = useState("");
  async function drop(id: string) {
    if (dropping) return;
    setDropping(id);
    try {
      await removeCost(id);
      await reload();
      onNotify?.("已删除这笔费用", "ok", ...undoToast(() => void putBack(id)));
    } catch (e) {
      onNotify?.((e as Error).message, "error");
    } finally {
      setDropping("");
    }
  }

  const putBack = (id: string) =>
    restoreCost(id)
      .then(reload)
      .then(() => onNotify?.("已放回这笔费用", "ok"), (e: Error) => onNotify?.(e.message, "error"));

  return (
    <section className="detail-stitch-legs" aria-labelledby="detail-costs-h">
      <header className="detail-stitch-panel-head">
        <h3 id="detail-costs-h">税费和转运费</h3>
      </header>
      {q.error ? <p className="form-msg form-msg-error">{(q.error as Error).message}</p> : null}
      {q.data && !q.data.length && !adding ? <p className="field-hint">到货被税、付了转运费，在这里记一笔，会分到这个包裹里每件货的成本上。预收的税后来退了，选「押金退回」；商家退的货款记在上面「退款」里。</p> : null}
      {to === "loose" && (q.data?.length || adding) ? <p className="field-hint">还没选这个包裹里是哪几件，先按这一单没选包裹的几件一起分。在「包裹和商品」里选好，会自动重新分。</p> : null}
      {to === "none" && (q.data?.length || adding) ? <p className="field-hint">这个包裹里还没有货，这笔钱记着，但没算进哪一件的成本。在「包裹和商品」里选好里面是哪几件，就会算进去。</p> : null}
      {(q.data || []).map((c) => (
        <p key={c.id} className="cost-row">
          <span>
            {COST_KIND_LABEL[c.kind]}
            {c.scopeType === "consolidation" ? "（整箱）" : ""} <b>{costText(c)}</b>
          </span>
          <small>{[c.paidDay, c.note].filter(Boolean).join(" · ")}</small>
          {c.scopeType === "package" ? (
            <button type="button" className="fwd-link" disabled={Boolean(dropping)} onClick={() => void drop(c.id)}>
              {dropping === c.id ? "正在删…" : "删除"}
            </button>
          ) : null}
        </p>
      ))}
      {adding ? (
        <CostForm
          kinds={["import_tax", "forwarding_fee", "deposit_refund", "other"]}
          currency="CNY"
          onCancel={() => setAdding(false)}
          onSubmit={async (body) => {
            await addCost("packages", packageId, body);
            setAdding(false);
            await reload();
            onNotify?.("已记下", "ok");
          }}
        />
      ) : (
        <button type="button" className="detail-leg-add" onClick={() => setAdding(true)}>
          ＋ 记一笔费用
        </button>
      )}
    </section>
  );
}
