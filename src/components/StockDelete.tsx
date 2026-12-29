import { useState } from "react";
import type { StockUnitView } from "../../shared/contracts/stock.ts";
import type { OrderActions } from "../app/useOrderActions.ts";
import { stageChipFor } from "../lib/forwardingApi.ts";
import type { Shipment } from "../types.ts";
import { DeleteShipmentsDialog } from "./DeleteShipmentsDialog.tsx";
import type { Notify } from "./Toast.tsx";

export type StockDeleteProps = {
  unit: StockUnitView;
  onClose: () => void;
  /** 删掉了：这一单的件都不在了 */
  onDone: () => void;
  onOnlyOne: () => void;
};

/**
 * 库存总表里点一件货的「删除」（v3.13.0）：删的是它那一单，进「最近删除」。
 * 从 App 传进库存页，不让库存页自己带上：帮手也用那一页，删除的接口他们进不去。
 */
export function StockDelete({ unit, shipments, onDelete, notify, onClose, onDone, onOnlyOne }: StockDeleteProps & { shipments: Shipment[]; onDelete: OrderActions["deleteShipments"]; notify: Notify }) {
  // 打开时是哪几行就删哪几行：删到一半清单刷新了，框不能跟着变
  const [rows] = useState(() => shipments.filter((s) => s.serverOrderId === unit.orderId));
  const [busy, setBusy] = useState(false);
  if (!rows.length) return null;
  const run = async (withBill: boolean) => {
    setBusy(true);
    const ok = await onDelete(rows, { withBill, stageLabel: (x) => stageChipFor(x, Date.now()).text.split(" · ")[0]! }).catch((e: Error) => void notify(e.message, "error"));
    setBusy(false);
    if (ok) onDone();
  };
  return <DeleteShipmentsDialog shipments={rows} busy={busy} onCancel={onClose} onConfirm={({ withBill }) => void run(withBill)} onOnlyOne={onOnlyOne} />;
}
