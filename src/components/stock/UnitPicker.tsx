import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import type { StockUnitView } from "../../../shared/contracts/stock.ts";
import { STOCK_STATUS_LABEL } from "../../../shared/domain/stock.ts";
import { fetchStock, stockKey } from "../../lib/stockApi.ts";
import { Thumb, yuan } from "./parts.tsx";

/** 搜在库的件来勾选（卖出、导入时手选）。 */
export function UnitPicker({ picked, onChange, initialQuery = "", max }: { picked: StockUnitView[]; onChange: (units: StockUnitView[]) => void; initialQuery?: string; max?: number }) {
  const [text, setText] = useState(initialQuery);
  const q = useDeferredValue(text.trim());
  const query = { q, status: "instock" as const, size: 30 };
  const found = useQuery({ queryKey: stockKey(query), queryFn: () => fetchStock(query), placeholderData: keepPreviousData });
  const has = new Set(picked.map((u) => u.id));
  const list = (found.data?.units ?? []).filter((u) => !u.surplus);
  return (
    <div className="trade-picker">
      <label className="field">
        <span>选商品</span>
        <input type="search" value={text} placeholder="商品名、订单号、商家编码" onChange={(e) => setText(e.target.value)} />
      </label>
      {found.error ? <p className="form-msg form-msg-error">{(found.error as Error).message}</p> : null}
      <ul aria-label="在库的件">
        {list.map((u) => (
          <li key={u.id}>
            <label>
              <input
                type="checkbox"
                className="ledger-check"
                checked={has.has(u.id)}
                disabled={!has.has(u.id) && max !== undefined && picked.length >= max}
                onChange={() => onChange(has.has(u.id) ? picked.filter((p) => p.id !== u.id) : [...picked, u])}
              />
              <Thumb src={u.thumb} name={u.name} />
              <span>
                <strong>{u.name}</strong>
                <small>{[STOCK_STATUS_LABEL[u.status], u.sku, u.of > 1 ? `第 ${u.seq} / ${u.of} 件` : "", u.cost?.total != null ? `成本 ${yuan(u.cost.total)}` : ""].filter(Boolean).join(" · ")}</small>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {found.data && !list.length ? <p className="od-muted">{q ? "没有找到在库的件。" : "库存里没有可以卖的件。"}</p> : null}
      {found.data && found.data.total > list.length ? <p className="od-muted">还有 {found.data.total - list.length} 件，搜一下会更快。</p> : null}
    </div>
  );
}
