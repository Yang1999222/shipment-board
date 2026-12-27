import { useId } from "react";
import { priceText } from "../../shared/domain/parcels.ts";
import { parseAmountText } from "../domain/orderInput.ts";
import type { ParcelDraft } from "../lib/newParcelForm.ts";
import { guessCarrier } from "../lib/tracking.ts";

/** 新增订单 · 其中一个包裹（v3.11.0）：单号、承运商、装的是什么、几件、每件多少钱。 */
export function NewParcelBlock({
  index,
  value,
  currency,
  sameAs,
  numberId,
  onChange,
  onRemove,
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
}) {
  const titleId = useId();
  const guessed = guessCarrier(value.trackingNo);
  const badPrice = priceText(value.price) === undefined;
  const wrote = badPrice ? null : parseAmountText(value.price)?.currency;
  const otherMoney = Boolean(wrote && currency && wrote !== currency);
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
      <label className="field">
        <span>物品名称</span>
        <input value={value.itemNote} placeholder="这个包裹里装的是什么" required onChange={(e) => onChange({ itemNote: e.target.value })} />
      </label>
      <label className="field">
        <span>数量</span>
        <input type="number" inputMode="numeric" min={1} max={9999} step={1} value={value.qty} onChange={(e) => onChange({ qty: e.target.value })} />
      </label>
      <label className="field">
        <span>每件多少钱（{currency ? `${currency}，` : ""}可选）</span>
        <input value={value.price} inputMode="decimal" autoComplete="off" placeholder="例如 1,299" aria-invalid={badPrice || otherMoney || undefined} onChange={(e) => onChange({ price: e.target.value })} />
        {badPrice ? <span className="field-hint field-hint-error">看不出是多少，请只写一个大于 0 的数字</span> : otherMoney ? <span className="field-hint field-hint-error">写的是 {wrote}，这一单选的是 {currency}</span> : null}
      </label>
    </div>
  );
}
