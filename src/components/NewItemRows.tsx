import { useEffect, useRef } from "react";
import { priceText } from "../../shared/domain/parcels.ts";
import { parseAmountText } from "../domain/orderInput.ts";
import { EMPTY_ITEM, itemTotal, MAX_NEW_ITEMS, type ItemDraft } from "../lib/newParcelForm.ts";
import { formatMoney } from "../lib/ticketTitle.ts";

/** 新增订单 · 物品（v3.11.0）：一行一样，能加能减，每样填几件、每件多少钱。 */
export function NewItemRows({
  items,
  currency,
  priced,
  idBase,
  placeholder,
  onChange,
  onRemove,
}: {
  items: ItemDraft[];
  /** 整单选的币种 */
  currency: string;
  /** 要不要填每件多少钱；只有一样的单，整单金额就够了 */
  priced: boolean;
  /** 名称那一格的 id 前缀，加一样以后光标放过去 */
  idBase: string;
  placeholder: string;
  onChange: (items: ItemDraft[]) => void;
  onRemove: (n: number) => void;
}) {
  const many = items.length > 1;
  const focusLast = useRef(false);
  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    document.getElementById(`${idBase}-${items.length - 1}`)?.focus();
  }, [idBase, items.length]);
  const set = (n: number, patch: Partial<ItemDraft>) => onChange(items.map((it, i) => (i === n ? { ...it, ...patch } : it)));
  return (
    <div className="add-items" role="group" aria-label="物品">
      {items.map((it, n) => {
        const badPrice = priceText(it.price) === undefined;
        const wrote = badPrice ? null : parseAmountText(it.price)?.currency;
        const otherMoney = Boolean(wrote && currency && wrote !== currency);
        const sum = itemTotal(it);
        const nth = many ? ` ${n + 1}` : "";
        return (
          <div className="add-item" data-priced={priced || undefined} key={n}>
            <label className="field">
              <span>物品名称{nth}</span>
              <input id={`${idBase}-${n}`} value={it.itemNote} placeholder={placeholder} required onChange={(e) => set(n, { itemNote: e.target.value })} />
            </label>
            <label className="field">
              <span>数量</span>
              <input type="number" inputMode="numeric" min={1} max={9999} step={1} value={it.qty} aria-label={`数量${nth}`} onChange={(e) => set(n, { qty: e.target.value })} />
            </label>
            {priced ? (
              <label className="field">
                <span>每件多少钱{currency ? `（${currency}）` : ""}</span>
                <input value={it.price} inputMode="decimal" autoComplete="off" placeholder="可不填" aria-invalid={badPrice || otherMoney || undefined} onChange={(e) => set(n, { price: e.target.value })} />
                {badPrice ? (
                  <span className="field-hint field-hint-error">看不出是多少，请只写一个大于 0 的数字</span>
                ) : otherMoney ? (
                  <span className="field-hint field-hint-error">
                    写的是 {wrote}，这一单选的是 {currency}
                  </span>
                ) : sum != null ? (
                  <span className="field-hint">
                    {it.qty.trim()} 件一共 {formatMoney(sum, currency)}
                  </span>
                ) : null}
              </label>
            ) : null}
            {many ? (
              <button type="button" className="btn-ghost btn-sm" aria-label={`删掉第 ${n + 1} 样物品`} onClick={() => onRemove(n)}>
                删掉
              </button>
            ) : null}
          </div>
        );
      })}
      {items.length < MAX_NEW_ITEMS ? (
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() => {
            focusLast.current = true;
            onChange([...items, EMPTY_ITEM]);
          }}
        >
          ＋ 再加一样物品
        </button>
      ) : (
        <span className="field-hint">一个包裹最多写 {MAX_NEW_ITEMS} 样</span>
      )}
    </div>
  );
}
