import { useEffect, useRef, type MouseEvent } from "react";
import type { Shipment } from "../types.ts";
import { routeLine } from "../lib/routeLine.ts";
import { isShipmentDone } from "../lib/shipmentDone.ts";
import { shipmentLight } from "../lib/shipmentLight.ts";
import { useNow } from "../lib/useNow.ts";
import { staleText } from "../../shared/domain/packageLight.ts";
import { mdTime } from "../lib/detailTimes.ts";
import { arrivalLabel } from "../lib/arrivalKind.ts";
import { LEDGER_COLUMNS, anchorOf, pageSelectionState, trackLegs, type LedgerColumnId } from "../lib/ledgerTable.ts";
import { ReceivedButton } from "./ReceivedButton.tsx";
import { StatusLight } from "./StatusLight.tsx";
import { packedText } from "../lib/ticketTitle.ts";
import { TagChips } from "./TagChips.tsx";
import { routeFor, type ForwardingData } from "../lib/forwardingApi.ts";
import { RouteChip } from "./RouteChip.tsx";
import type { OrderCosts } from "../../shared/contracts/stock.ts";
import { yuan } from "./stock/parts.tsx";

function productTitle(s: Shipment): string {
  return (s.item || s.name || "未命名运单").trim();
}

function TrackCell({
  value,
  label,
  verified,
  onCopy,
}: {
  value: string;
  label: string;
  verified?: boolean;
  onCopy: (text: string, what: string) => void;
}) {
  if (!value) return <span className="track-pending">待回传</span>;
  return (
    <span className="ledger-track">
      <span className="mono-track" title={value}>
        {value}
      </span>
      <button
        type="button"
        className="ledger-copy"
        aria-label={`复制${label} ${value}`}
        title={`复制${label}`}
        onClick={() => onCopy(value, label)}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5" y="5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M11 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {verified ? <span className="track-verified">已核实</span> : null}
    </span>
  );
}

/** 整单的成本；有件没填就标出来，不当 0。一单几个包裹的标明「整单」：几行都是这个数，不标看着像花了两倍。 */
function OrderCost({ cost: c, shipment }: { cost?: OrderCosts[string]; shipment: Shipment }) {
  if (!c) return <span className="track-none">—</span>;
  if (c.cost == null) return <span className="trade-missing">未填</span>;
  // 「整单」放在下面那行：和钱写在一行会把这一列撑宽，1440 的屏幕上「操作」就露不全
  const under = [(shipment.packageTotal ?? 1) > 1 && "整单", c.units > 1 && `${c.units} 件${c.uncosted ? `，${c.uncosted} 件没填` : ""}`].filter(Boolean).join(" ");
  return (
    <span className="ledger-cost" title={c.approx ? "旧货按订单金额估的，不含后来的税费和运费" : undefined}>
      {c.approx ? "约 " : ""}{yuan(c.cost)}
      {under ? <small>{under}</small> : null}
    </span>
  );
}

function HeadCheckbox({
  state,
  onToggle,
}: {
  state: "none" | "some" | "all";
  onToggle: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <label className="pick-hit">
      <input
        ref={ref}
        type="checkbox"
        className="ledger-check"
        aria-label="全选当前页"
        checked={state === "all"}
        onChange={onToggle}
      />
    </label>
  );
}

/** 过期的那句长，只在逗号后面换行，不把日期拆开。 */
function EtaCell({ shipment, nowMs }: { shipment: Shipment; nowMs: number }) {
  const eta = arrivalLabel(shipment, nowMs);
  if (!eta) return <td className="ledger-col-eta">—</td>;
  const [first, rest] = eta.text.replace(/^预计 /, "").split("，");
  return (
    <td className="ledger-col-eta" data-overdue={eta.overdue || undefined}>
      {first}
      {rest ? <>，<br />{rest}</> : null}
    </td>
  );
}

/**
 * v2.42.0 清单表格：表头和「复选框 + 商品」列固定，其余列在容器里横向滚动。
 * 点一行打开订单抽屉；点复选框、复制按钮、「查看详情」「已签收」不会再触发行点击。
 */
export function LedgerTable({
  shipments,
  columns,
  caption,
  onSelect,
  onComplete,
  onUndoComplete,
  busyKeys,
  selected,
  onToggleRow,
  onToggleAll,
  onCopy,
  forwarding,
  costs,
}: {
  shipments: Shipment[];
  columns: LedgerColumnId[];
  caption: string;
  onSelect?: (shipment: Shipment) => void;
  onComplete?: (shipment: Shipment) => void | Promise<void>;
  onUndoComplete?: (shipment: Shipment) => void | Promise<void>;
  busyKeys?: ReadonlySet<string>;
  /** 给了就显示复选框列（只管当前页） */
  selected?: ReadonlySet<string>;
  onToggleRow?: (anchor: string) => void;
  onToggleAll?: () => void;
  onCopy: (text: string, what: string) => void;
  /** 有了就在路线旁显示直邮 / 转运 */
  forwarding?: ForwardingData;
  /** 每单的成本（进销存算的） */
  costs?: OrderCosts;
}) {
  // 停更几小时每分钟自己变；只重画这张表（一页几行），不动整个清单
  const nowMs = useNow();
  const show = new Set(columns);
  const selectable = Boolean(selected && onToggleRow);
  const pageIds = shipments.map(anchorOf);
  const headState = selected ? pageSelectionState(selected, pageIds) : "none";

  function rowClick(e: MouseEvent<HTMLTableRowElement>, s: Shipment) {
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, label, select, textarea")) return;
    if (window.getSelection()?.toString()) return; // 在选单号文字
    // 让抽屉关掉后把焦点还给这一行
    e.currentTarget.querySelector<HTMLButtonElement>(".summary-link")?.focus();
    onSelect?.(s);
  }

  return (
    <div className="ledger-table-wrap" tabIndex={-1}>
      <table className="ledger-table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {selectable ? (
              <th scope="col" className="ledger-col-check">
                <HeadCheckbox state={headState} onToggle={() => onToggleAll?.()} />
              </th>
            ) : null}
            <th scope="col" className="ledger-col-name" data-after-check={selectable ? "true" : undefined}>
              商品与路线
            </th>
            {LEDGER_COLUMNS.filter((c) => show.has(c.id)).map((c) => (
              <th key={c.id} scope="col" className={`ledger-col-${c.id}`}>
                {c.label}
              </th>
            ))}
            <th scope="col" className="ledger-col-actions">
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          {shipments.map((shipment) => {
            const anchor = anchorOf(shipment);
            const done = isShipmentDone(shipment);
            const canUndo = done && Boolean(shipment.doneByHand) && Boolean(shipment.serverPackageId) && Boolean(onUndoComplete);
            const busy = busyKeys?.has(anchor) ?? false;
            const legs = trackLegs(shipment);
            const isOn = selected?.has(anchor) ?? false;
            const title = productTitle(shipment);
            const packed = packedText(shipment);
            const route = routeFor(shipment, forwarding);
            const light = shipmentLight(shipment, nowMs);
            return (
              <tr
                key={anchor}
                data-anchor={anchor}
                data-tone={shipment.tone}
                data-selected={isOn ? "true" : undefined}
                onClick={(e) => rowClick(e, shipment)}
              >
                {selectable ? (
                  <td className="ledger-col-check">
                    <label className="pick-hit">
                      <input
                        type="checkbox"
                        className="ledger-check"
                        aria-label={`选择 ${title}`}
                        checked={isOn}
                        onChange={() => onToggleRow?.(anchor)}
                      />
                    </label>
                  </td>
                ) : null}
                <th scope="row" className="ledger-col-name" data-after-check={selectable ? "true" : undefined}>
                  <button
                    type="button"
                    className="summary-link"
                    title={[title, shipment.packed?.left && "这个包裹里还没选商品，写的是这一单还没选在哪个包裹的", routeLine(shipment), shipment.remark && `备注：${shipment.remark}`].filter(Boolean).join("\n")}
                    onClick={() => onSelect?.(shipment)}
                  >
                    <span className="summary-name-line">
                      <StatusLight light={light} speak />
                      <span className="summary-name">{title}</span>
                    </span>
                    <span className="summary-route">
                      {route ? <RouteChip view={route} /> : null}
                      {packed ? `${packed} · ` : null}
                      {routeLine(shipment)}
                    </span>
                  </button>
                  <TagChips tags={shipment.tags} category={shipment.category} />
                </th>
                {show.has("intl") ? (
                  <td className="ledger-col-intl">
                    {legs.intl ? (
                      <TrackCell value={legs.intl} label="国际段单号" onCopy={onCopy} />
                    ) : (
                      <span className="track-none">—</span>
                    )}
                  </td>
                ) : null}
                {show.has("cn") ? (
                  <td className="ledger-col-cn">
                    <TrackCell value={legs.domestic} label="国内段单号" verified={legs.domesticVerified} onCopy={onCopy} />
                  </td>
                ) : null}
                {show.has("stage") ? (
                  <td className="ledger-col-stage">
                    {light.staleHours == null ? (
                      <span className="stage-chip">{light.label}</span>
                    ) : (
                      // 放不下时在「·」后面换行，不把表格撑宽
                      <span className="stage-chip" data-tone="stale">
                        <span>{light.label} ·</span> <span>{staleText(light.staleHours)}</span>
                      </span>
                    )}
                  </td>
                ) : null}
                {show.has("latest") ? (
                  <td className="ledger-col-latest" title={shipment.latest}>
                    <span className="ledger-clip">{shipment.latest || "—"}</span>
                  </td>
                ) : null}
                {show.has("cost") ? <td className="ledger-col-cost"><OrderCost shipment={shipment} cost={shipment.serverOrderId ? costs?.[shipment.serverOrderId] : undefined} /></td> : null}
                {show.has("eventAt") ? (
                  <td className="ledger-col-eventAt">{mdTime(shipment.eventAt) || "—"}</td>
                ) : null}
                {show.has("eta") ? <EtaCell shipment={shipment} nowMs={nowMs} /> : null}
                {show.has("remark") ? (
                  <td className="ledger-col-remark" title={shipment.remark || undefined}>
                    <span className="ledger-clip">{shipment.remark || "—"}</span>
                  </td>
                ) : null}
                <td className="ledger-col-actions">
                  <div className="summary-actions">
                    <button type="button" className="summary-detail-link" onClick={() => onSelect?.(shipment)}>
                      查看详情
                    </button>
                    <ReceivedButton shipment={shipment} receive={{ onReceived: onComplete, busyKeys }} />
                    {canUndo ? (
                      <button
                        type="button"
                        className="btn-complete btn-received"
                        data-undo="true"
                        disabled={busy}
                        aria-busy={busy || undefined}
                        aria-label={`撤销「已签收」：${title}`}
                        title="还没到你手里：撤销「已签收」，改回原来的状态"
                        onClick={() => void onUndoComplete?.(shipment)}
                      >
                        {busy ? <span className="btn-spinner" aria-hidden="true" /> : "撤销"}
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
