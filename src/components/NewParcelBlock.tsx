import { useId } from "react";
import { itemsOf, withItems, type ParcelDraft } from "../lib/newParcelForm.ts";
import { guessCarrier } from "../lib/tracking.ts";
import { FreightInput } from "./FreightInput.tsx";
import { NewItemRows } from "./NewItemRows.tsx";

/** 新增订单 · 其中一个包裹（v3.11.0）：单号、承运商、运费、装的是哪几样、几件、每件多少钱。 */
export function NewParcelBlock({
  index,
  value,
  currency,
  sameAs,
  numberId,
  onChange,
  onRemove,
  onRemoveItem,
}: {
  /** 第几个，从 0 数 */
  index: number;
  value: ParcelDraft;
  /** 整单选的币种 */
  currency: string;
  /** 单号和前面第几个一样（从 0 数），没有是 -1 */
  sameAs: number;
  /** 单号那一格的 id，加一块以后光标放过去 */
  numberId: string;
  onChange: (patch: Partial<ParcelDraft>) => void;
  onRemove?: () => void;
  /** 删掉里面的第几样，从 0 数 */
  onRemoveItem: (n: number) => void;
}) {
  const titleId = useId();
  const guessed = guessCarrier(value.trackingNo);
  return (
    <div className="add-parcel" role="group" aria-labelledby={titleId}>
      <div className="add-parcel-head">
        <strong id={titleId}>第 {index + 1} 个包裹</strong>
        {onRemove ? (
          <button type="button" className="btn-ghost btn-sm" aria-label={`删掉第 ${index + 1} 个包裹`} onClick={onRemove}>
            删掉
          </button>
        ) : null}
      </div>
      <label className="field">
        <span>运单号（可选）</span>
        <input id={numberId} value={value.trackingNo} placeholder="还没发货就先空着" autoComplete="off" aria-invalid={sameAs >= 0 || undefined} onChange={(e) => onChange({ trackingNo: e.target.value })} />
        {sameAs >= 0 ? (
          <span className="field-hint field-hint-error">和第 {sameAs + 1} 个包裹的单号一样，同一个单号只算一个包裹</span>
        ) : guessed ? (
          <span className="field-hint">识别为 {guessed.name}</span>
        ) : null}
      </label>
      <label className="field">
        <span>承运商（可选）</span>
        <input value={value.carrier} placeholder={guessed?.name || "DHL / 顺丰 / ECMS…"} autoComplete="off" onChange={(e) => onChange({ carrier: e.target.value })} />
      </label>
      <FreightInput id={`${numberId}-fee`} fee={value.fee} feeCurrency={value.feeCurrency} currency={currency} onChange={onChange} />
      <NewItemRows items={itemsOf(value)} currency={currency} priced idBase={`${numberId}-item`} placeholder="这个包裹里装的是什么" onChange={(items) => onChange(withItems(items))} onRemove={onRemoveItem} />
    </div>
  );
}
