import { AmountCurrencyInput } from "./AmountCurrencyInput.tsx";

/** 新增订单 · 一个包裹的运费（v3.13.0）：另外付的才填，存成这个包裹的转运费，算进成本。币种没选过就跟着整单。 */
export function FreightInput({ id, fee, feeCurrency, currency, onChange }: { id: string; fee: string; feeCurrency: string; currency: string; onChange: (patch: { fee: string; feeCurrency: string }) => void }) {
  const shown = feeCurrency || currency;
  return (
    <AmountCurrencyInput
      id={id}
      label="运费（可选）"
      amount={fee}
      currency={shown}
      hint="转运费、邮费另外付的才填，算进成本；实付里已经含的不用填"
      onChange={(next) => onChange({ fee: next.amount, feeCurrency: next.amount.trim() || next.currency !== shown ? next.currency : "" })}
    />
  );
}
