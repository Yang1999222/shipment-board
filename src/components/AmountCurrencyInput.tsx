import type { ReactNode } from "react";
import { AMOUNT_CURRENCIES, parseAmountText } from "../domain/orderInput.ts";

/**
 * 金额 + 币种 (v2.4.0). The amount stays the text the person typed, so
 * "1,299" or "$12" never turns into NaN while typing; a symbol or code in
 * the text ("$", "円", "USD") picks the currency.
 */
export function AmountCurrencyInput({
  id,
  label = "金额",
  amount,
  currency,
  onChange,
  tag,
  hint,
  autoFocus,
}: {
  id: string;
  label?: string;
  amount: string;
  currency: string;
  onChange: (next: { amount: string; currency: string }) => void;
  /** e.g. the 待确认 / 空 tag of a pasted candidate. */
  tag?: ReactNode;
  /** 没有别的话要说时写的一句 */
  hint?: string;
  autoFocus?: boolean;
}) {
  const code = currency.trim().toUpperCase();
  const known = AMOUNT_CURRENCIES.some((c) => c.code === code);
  const parsed = amount.trim() ? parseAmountText(amount) : null;
  const bad = Boolean(amount.trim()) && !parsed;

  function typeAmount(text: string) {
    const p = text.trim() ? parseAmountText(text) : null;
    onChange({ amount: text, currency: p?.currency || currency });
  }

  return (
    <div className="field amount-field">
      <label htmlFor={id}>
        {label}
        {tag}
      </label>
      <div className="amount-field-row">
        <select
          aria-label={`${label}币种`}
          value={code}
          onChange={(e) => onChange({ amount, currency: e.target.value })}
        >
          <option value="">币种</option>
          {AMOUNT_CURRENCIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code} {c.name}
            </option>
          ))}
          {code && !known ? <option value={code}>{code}</option> : null}
        </select>
        <input
          id={id}
          value={amount}
          inputMode="decimal"
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder="例如 1,299 或 $12.50"
          aria-invalid={bad || undefined}
          onChange={(e) => typeAmount(e.target.value)}
        />
      </div>
      {bad ? (
        <span className="field-hint field-hint-error">看不出是多少，请只写一个数字，如 1299.5</span>
      ) : parsed && amount.trim() !== parsed.amount ? (
        <span className="field-hint">按 {parsed.amount}{code ? ` ${code}` : ""} 保存</span>
      ) : amount.trim() && !code ? (
        <span className="field-hint">还没选币种</span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </div>
  );
}
