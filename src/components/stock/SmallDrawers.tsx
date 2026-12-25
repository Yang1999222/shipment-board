/** 手动出库、补填采购金额。 */
import { useState } from "react";
import type { StockUnitView } from "../../../shared/contracts/stock.ts";
import { orderDayText, RATE_DAY_NOTE } from "../../../shared/domain/orderDayText.ts";
import { groupBy, WRITE_OFF_REASONS } from "../../../shared/domain/stock.ts";
import { fillOrderCosts, writeOffUnits } from "../../lib/stockApi.ts";
import { CurrencySelect } from "../CostForm.tsx";
import { Drawer, Thumb } from "./parts.tsx";

export function WriteOffDrawer({ units, onClose, onDone }: { units: StockUnitView[]; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<string>(WRITE_OFF_REASONS[0]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true);
    try {
      await writeOffUnits(units.map((u) => u.id), reason, note);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Drawer title={`手动出库 ${units.length} 件`} onClose={onClose} busy={busy} foot={<button type="button" className="btn-primary" disabled={busy} onClick={() => void submit()}>确认出库</button>}>
      <div className="trade-form">
        <p className="od-muted">丢了、自用、送人的货：不再算库存和占用资金。之后可以撤销。</p>
        <fieldset className="trade-channels"><legend>原因</legend><div className="wh-seg">{WRITE_OFF_REASONS.map((r) => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div></fieldset>
        <label className="field"><span>备注（可不填）</span><input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </div>
    </Drawer>
  );
}

const SITE_CURRENCY: [RegExp, string][] = [[/\.co\.jp|日/i, "JPY"], [/\.de|德/i, "EUR"], [/\.co\.uk|英/i, "GBP"], [/\.com|美/i, "USD"]];

/** 按订单补填没登记的采购金额。一单几件只填一次。 */
export function FillCostDrawer({ units, onClose, onDone }: { units: StockUnitView[]; onClose: () => void; onDone: (n: number) => void }) {
  const orders = groupBy(units.filter((u) => u.cost?.total == null), (u) => u.orderId);
  const [rows, setRows] = useState(() => orders.map((g) => ({ amount: "", currency: SITE_CURRENCY.find(([re]) => re.test(g[0]!.platform))?.[1] ?? "CNY" })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    const items = orders.flatMap((g, i) => (rows[i]!.amount.trim() ? [{ orderId: g[0]!.orderId, ...rows[i]! }] : []));
    if (!items.length) return setError("至少填一单的金额");
    setBusy(true);
    try {
      onDone((await fillOrderCosts(items)).changed);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Drawer title="补填采购金额" onClose={onClose} busy={busy} foot={<button type="submit" form="trade-cost" className="btn-primary" disabled={busy}>保存</button>}>
      <form id="trade-cost" className="trade-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="od-muted">填整单实际付的钱（含运费和预收的税），会折成人民币（{RATE_DAY_NOTE}），再分到每一件。不知道的先空着。</p>
        <ul className="trade-picked" aria-label="没填金额的订单">
          {orders.map((g, i) => (
            <li key={g[0]!.orderId}>
              <Thumb src={g[0]!.thumb} name={g[0]!.name} />
              <span><strong>{g[0]!.name}</strong><small>{[g[0]!.platform, g[0]!.orderNo, orderDayText(g[0]!.orderedDay, g[0]!.dayRecorded), g.length > 1 ? `${g.length} 件` : ""].filter(Boolean).join(" · ")}</small></span>
              <span className="trade-inline">
                <input aria-label={`${g[0]!.name} 整单实付`} inputMode="decimal" autoComplete="off" placeholder="整单实付" value={rows[i]!.amount} onChange={(e) => setRows(rows.map((r, k) => (k === i ? { ...r, amount: e.target.value } : r)))} />
                <CurrencySelect value={rows[i]!.currency} onChange={(currency) => setRows(rows.map((r, k) => (k === i ? { ...r, currency } : r)))} />
              </span>
            </li>
          ))}
        </ul>
        {error ? <p className="form-msg form-msg-error" role="alert">{error}</p> : null}
      </form>
    </Drawer>
  );
}
