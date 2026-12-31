import { categoryBrandPath } from "../../../shared/domain/brand.ts";
import type { MouseEvent } from "react";
import type { StockUnitView } from "../../../shared/contracts/stock.ts";
import { ROUTE_LABEL } from "../../../shared/domain/packageRoute.ts";
import { stockLatest } from "../../lib/stockLight.ts";
import { useNow } from "../../lib/useNow.ts";
import { Cost, DateTag, LogisticsState, paidText, Profit, StatusChip, Thumb, useNarrow, yuan } from "./parts.tsx";

/** 这一件现在最该做的事。 */
export function nextStep(u: StockUnitView): "list" | "sell" | "ship" | null {
  if (u.surplus || u.saleState === "written_off") return null;
  if (u.saleState === "sold") return u.sale?.status === "expected" && !u.sale.shipped ? "ship" : null;
  return u.saleState === "listed" ? "sell" : "list";
}
const STEP_LABEL = { list: "上架", sell: "卖出", ship: "记发货" } as const;

/** 卖出、出库了的记录要留着，多出来的件跟着件数走，都不能从这里删。 */
const canDelete = (u: StockUnitView) => !u.surplus && u.saleState !== "sold" && u.saleState !== "written_off";

const priceOf = (u: StockUnitView) => (u.sale ? (u.sale.units === 1 ? { text: yuan(u.sale.price), note: "成交" } : { text: yuan(u.sale.price), note: `${u.sale.units} 件一起卖` }) : u.listPrice ? { text: yuan(u.listPrice), note: "挂牌" } : null);

export type StockTableProps = {
  units: StockUnitView[];
  caption: string;
  onOpen: (u: StockUnitView) => void;
  onStep: (step: "list" | "sell" | "ship", u: StockUnitView) => void;
  /** 删掉这一件所在的单；帮手没有 */
  onDelete?: (u: StockUnitView) => void;
  selected?: ReadonlySet<string>;
  onToggle?: (id: string) => void;
  onToggleAll?: () => void;
};

/** 每件货一行（R3.3）。手机上换成卡片，同样的内容和按钮。 */
export function StockTable(props: StockTableProps) {
  const narrow = useNarrow();
  const now = useNow();
  return narrow ? <Cards {...props} now={now} /> : <Table {...props} now={now} />;
}

function Table({ units, caption, onOpen, onStep, onDelete, selected, onToggle, onToggleAll, now }: StockTableProps & { now: number }) {
  const money = units.some((u) => u.cost !== undefined);
  const all = units.length > 0 && units.every((u) => selected?.has(u.id));
  const rowClick = (e: MouseEvent, u: StockUnitView) => {
    if ((e.target as HTMLElement).closest("button, a, input, label") || window.getSelection()?.toString()) return;
    onOpen(u);
  };
  return (
    <div className="ledger-table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table className="ledger-table trade-table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {selected ? <th className="ledger-col-check"><input type="checkbox" className="ledger-check" aria-label="全选当前页" checked={all} onChange={onToggleAll} /></th> : null}
            <th className="ledger-col-name" data-after-check={selected ? "true" : undefined}>商品</th>
            <th>状态</th>
            <th>路线</th>
            <th>物流现状</th>
            <th>日期</th>
            {money ? <th className="trade-num">买入价</th> : null}
            {money ? <th className="trade-num">成本</th> : null}
            <th className="trade-num">卖价</th>
            {money ? <th className="trade-num">利润</th> : null}
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {units.map((u) => {
            const step = nextStep(u);
            const price = priceOf(u);
            return (
              <tr key={u.id} data-selected={selected?.has(u.id) || undefined} onClick={(e) => rowClick(e, u)}>
                {selected ? <td className="ledger-col-check"><input type="checkbox" className="ledger-check" aria-label={`选中 ${u.name}`} checked={selected.has(u.id)} onChange={() => onToggle?.(u.id)} /></td> : null}
                <td className="ledger-col-name" data-after-check={selected ? "true" : undefined}>
                  <button type="button" className="trade-item" onClick={() => onOpen(u)}>
                    <Thumb src={u.thumb} name={u.name} />
                    <span>
                      <strong title={u.name}>{u.name}</strong>
                      <small>{[u.platform, kindOf(u), u.of > 1 ? `第 ${u.seq} / ${u.of} 件` : "", u.sku].filter(Boolean).join(" · ")}</small>
                    </span>
                  </button>
                </td>
                <td><StatusChip unit={u} /></td>
                <td>{ROUTE_LABEL[u.route]}{u.forwarder ? <small className="trade-sub">{u.forwarder}</small> : null}</td>
                <td className="trade-latest"><LogisticsState unit={u} now={now} /><small className="trade-sub" title={stockLatest(u)}>{stockLatest(u)}</small></td>
                <td className="trade-dates">{u.dates.map((d) => <DateTag key={d.kind} date={d} label={u.dates.length > 1} />)}</td>
                {money ? <td className="trade-num">{paidText(u) ?? <span className="trade-none">—</span>}</td> : null}
                {money ? <td className="trade-num"><button type="button" className="trade-money" title="看成本怎么算的" onClick={() => onOpen(u)}><Cost u={u} /></button></td> : null}
                <td className="trade-num">{price ? <>{price.text}<small className="trade-sub">{price.note}</small></> : <span className="trade-none">—</span>}</td>
                {money ? <td className="trade-num">{u.sale ? (u.sale.units > 1 ? <small className="trade-sub">看整笔</small> : <Profit value={u.profit} />) : <span className="trade-none">—</span>}</td> : null}
                <td className="trade-ops">
                  {step ? <button type="button" className="summary-action" onClick={() => onStep(step, u)}>{STEP_LABEL[step]}</button> : null}
                  {step === "list" ? <button type="button" className="summary-action" onClick={() => onStep("sell", u)}>卖出</button> : null}
                  {onDelete && canDelete(u) ? <button type="button" className="summary-action" data-tone="danger" aria-label={`删除 ${u.name}`} onClick={() => onDelete(u)}>删除</button> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 分类 › 品牌（分类只写最细的一级，完整的在详情里） */
const kindOf = (u: StockUnitView) => categoryBrandPath(u.category && { name: u.category.name, parentName: null }, u.brand);

function Cards({ units, caption, onOpen, onStep, onDelete, selected, onToggle, now }: StockTableProps & { now: number }) {
  return (
    <ul className="trade-cards" aria-label={caption}>
      {units.map((u) => {
        const step = nextStep(u);
        const price = priceOf(u);
        return (
          <li key={u.id} data-selected={selected?.has(u.id) || undefined}>
            {selected ? <label className="pick-hit"><input type="checkbox" className="ledger-check" aria-label={`选中 ${u.name}`} checked={selected.has(u.id)} onChange={() => onToggle?.(u.id)} /></label> : null}
            <button type="button" className="trade-item" onClick={() => onOpen(u)}>
              <Thumb src={u.thumb} name={u.name} />
              <span>
                <strong>{u.name}</strong>
                <small>{[u.platform, kindOf(u), u.of > 1 ? `${u.seq}/${u.of}` : "", ROUTE_LABEL[u.route]].filter(Boolean).join(" · ")}</small>
                <StatusChip unit={u} />
                <span className="trade-card-state"><LogisticsState unit={u} now={now} /><small>{stockLatest(u)}</small></span>
                <span className="trade-card-line">
                  {u.dates.map((d) => <DateTag key={d.kind} date={d} label />)}
                  {u.cost ? <span>成本 <Cost u={u} /></span> : null}
                  {price ? <span>{price.note} {price.text}</span> : null}
                </span>
              </span>
            </button>
            <span className="trade-card-btns">
              {step ? <button type="button" className="btn-secondary btn-sm" onClick={() => onStep(step, u)}>{STEP_LABEL[step]}</button> : null}
              {onDelete && canDelete(u) ? <button type="button" className="btn-ghost btn-sm trade-card-del" aria-label={`删除 ${u.name}`} onClick={() => onDelete(u)}>删除</button> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
