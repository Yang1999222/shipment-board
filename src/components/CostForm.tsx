import { useState } from "react";
import { COST_KIND_LABEL, parseCostAmount, type CostKind } from "../../shared/domain/costs.ts";
import type { CostBody } from "../lib/boxesApi.ts";
import { todayBeijing } from "../lib/costText.ts";
import { WAREHOUSE_CURRENCIES } from "../lib/warehousesApi.ts";

export function CurrencySelect({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <select aria-label="币种" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {WAREHOUSE_CURRENCIES.map((c) => (
        <option key={c.code} value={c.code}>
          {c.code}
        </option>
      ))}
    </select>
  );
}

/** 记一笔后来发生的费用：转运费、进口税、其他。 */
export function CostForm({
  kinds,
  currency: initialCurrency,
  onSubmit,
  onCancel,
}: {
  kinds: CostKind[];
  currency: string;
  onSubmit: (body: CostBody) => Promise<void>;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<CostKind>(kinds[0]!);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(initialCurrency);
  const [paidDay, setPaidDay] = useState(() => todayBeijing());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    const a = parseCostAmount(amount);
    if ("error" in a) {
      setError(a.error);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit({ kind, amount: a.value, currency, paidDay, note: note.trim() });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form
      className="cost-form"
      aria-label="记一笔费用"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {kinds.length > 1 ? (
        <label>
          <span>类型</span>
          <select value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as CostKind)}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {COST_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label>
        <span>{kinds.length > 1 ? "金额" : COST_KIND_LABEL[kind]}</span>
        <span className="cost-amount">
          <input inputMode="decimal" autoFocus value={amount} disabled={busy} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} />
          <CurrencySelect value={currency} onChange={setCurrency} disabled={busy} />
        </span>
      </label>
      <label>
        <span>付款日期</span>
        <input type="date" value={paidDay} max={todayBeijing()} disabled={busy} onChange={(e) => setPaidDay(e.target.value)} />
      </label>
      <label>
        <span>备注</span>
        <input value={note} maxLength={200} disabled={busy} placeholder="可不填" onChange={(e) => setNote(e.target.value)} />
      </label>
      {error ? (
        <p className="form-msg form-msg-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="cost-form-actions">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn-primary btn-sm" disabled={busy || !amount.trim()}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </form>
  );
}
