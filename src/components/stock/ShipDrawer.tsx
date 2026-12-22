import { useState } from "react";
import type { SaleView } from "../../../shared/contracts/stock.ts";
import { todayBeijing } from "../../lib/costText.ts";
import { shipSale } from "../../lib/stockApi.ts";
import { Drawer, Thumb, yuan } from "./parts.tsx";

/** 记发货：只记运费和日期；可以几笔一起记。 */
export function ShipDrawer({ sales, onClose, onDone }: { sales: SaleView[]; onClose: () => void; onDone: (n: number) => void }) {
  const [fees, setFees] = useState(() => sales.map(() => ""));
  const [day, setDay] = useState(todayBeijing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());

  async function submit() {
    if (fees.some((f) => f.trim() && !/^\d{1,9}(\.\d{1,2})?$/.test(f.trim()))) return setError("运费要是数字，最多 2 位小数");
    setBusy(true);
    setError("");
    const ok = new Set(done);
    try {
      for (const [i, s] of sales.entries()) {
        if (ok.has(s.id)) continue;
        await shipSale(s.id, { shippingFee: fees[i]!.trim() || "0", shippedDay: day });
        ok.add(s.id);
        setDone(new Set(ok));
      }
      onDone(sales.length);
    } catch (e) {
      setError(`${ok.size ? `前 ${ok.size} 笔已经记好。` : ""}${(e as Error).message}`);
      setBusy(false);
    }
  }
  return (
    <Drawer title={sales.length > 1 ? `记 ${sales.length} 笔发货` : "记发货"} onClose={onClose} busy={busy} foot={<button type="submit" form="trade-ship" className="btn-primary" disabled={busy}>{busy ? "保存中…" : "确认发货"}</button>}>
      <form id="trade-ship" className="trade-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <ul className="trade-picked" aria-label="要发货的卖出">
          {sales.map((s, i) => {
            const waiting = s.units.some((u) => u.place !== "inhand");
            return (
              <li key={s.id}>
                <Thumb src={s.units[0]?.thumb ?? null} name={s.units[0]?.name ?? "?"} />
                <span><strong>{s.units.map((u) => u.name).join("、")}</strong><small>{[s.channel?.name, yuan(s.price), waiting ? "有件还没到手" : ""].filter(Boolean).join(" · ")}</small></span>
                {done.has(s.id) ? <small>已记好</small> : <label className="trade-inline"><span className="visually-hidden">运费</span><input inputMode="decimal" autoComplete="off" placeholder="运费" value={fees[i]} onChange={(e) => setFees(fees.map((f, k) => (k === i ? e.target.value : f)))} /></label>}
              </li>
            );
          })}
        </ul>
        {sales.length > 1 && fees[0] ? <button type="button" className="od-link trade-left" onClick={() => setFees(fees.map(() => fees[0]!))}>都填 {fees[0]}</button> : null}
        <label className="field"><span>发货日期</span><input type="date" value={day} max={todayBeijing()} onChange={(e) => setDay(e.target.value)} /></label>
        <p className="field-hint">不填运费按 0 算。发货后过几天没退货，会自动算成交易成功（天数在「设置 → 销售渠道」里改）。</p>
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </form>
    </Drawer>
  );
}
