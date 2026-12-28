import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { SaleView, StockUnitView, TodoPiece } from "../../../shared/contracts/stock.ts";
import { fetchSale, fetchUnits, TRADE_KEY } from "../../lib/stockApi.ts";
import { ListDrawer } from "./ListDrawer.tsx";
import { SaleDrawer } from "./SaleDrawer.tsx";
import { SellDrawer } from "./SellDrawer.tsx";
import { ShipDrawer } from "./ShipDrawer.tsx";
import { MailCheckDrawer } from "./MailCheck.tsx";
import { BatchSellDrawer } from "./BatchSellDrawer.tsx";
import { FillPricesDrawer } from "./FillPricesDrawer.tsx";
import { FillCostDrawer, WriteOffDrawer } from "./SmallDrawers.tsx";
import { StockDrawer } from "./StockDrawer.tsx";
import { undoToast, type Notify } from "../Toast.tsx";
import { DuplicateDrawer } from "../tidy/DuplicateDrawer.tsx";
import { ForwarderFeeDrawer } from "../tidy/ForwarderFeeDrawer.tsx";
import { NamesDrawer } from "../tidy/NamesDrawer.tsx";

export type TradePanel =
  /** pieces：并在一行里的几件，抽屉里能换着看 */
  | { kind: "unit"; id: string; pieces?: TodoPiece[] }
  | { kind: "sell" | "list" | "writeoff" | "cost"; units: StockUnitView[] }
  | { kind: "ship"; sales: SaleView[] }
  | { kind: "mail" | "dups" | "prices" | "names" | "fees" }
  /** 分别卖出：每件各一笔。不给 unitIds = 在手没卖的全部列出来补记 */
  | { kind: "batchsell"; unitIds?: string[] }
  | { kind: "sale"; sale: SaleView };

export type TradeActions = {
  open: (p: TradePanel) => void;
  /** 只知道编号时先读一下再打开 */
  openSale: (saleId: string, then?: "sale" | "ship") => void;
  openUnit: (unitId: string | readonly string[], then: "sell" | "list") => void;
  /** 做一件事：成功刷新并提示，失败把原因提示出来。给了 undo，提示条里有「撤销」 */
  act: <T>(run: () => Promise<T>, done: string, undo?: (result: T) => { run: () => Promise<unknown>; done: string } | null) => Promise<boolean>;
  changed: (message?: string) => void;
  /** 管理员、成员 = true；帮手没有出库、交易成功、补成本 */
  full: boolean;
  onOpenShipment?: (orderId: string, packageId?: string) => void;
};

/** 库存、卖出、首页共用的一套抽屉和动作。 */
export function useTrade({ notify, onOrdersChanged, onOpenShipment, onSelectionDone, full = true }: {
  notify: Notify;
  onOrdersChanged?: () => void;
  onOpenShipment?: (orderId: string, packageId?: string) => void;
  onSelectionDone?: () => void;
  full?: boolean;
}): TradeActions & { panel: ReactNode } {
  const client = useQueryClient();
  const [panel, setPanel] = useState<TradePanel | null>(null);
  const close = () => setPanel(null);
  const changed = (message?: string) => {
    void client.invalidateQueries({ queryKey: TRADE_KEY });
    onOrdersChanged?.();
    if (message) notify(message);
  };
  const finish = (message: string) => {
    close();
    onSelectionDone?.();
    changed(message);
  };
  const failed = (e: Error) => notify(e.message, "error");
  const actions: TradeActions = {
    open: setPanel,
    openSale: (saleId, then = "sale") => void fetchSale(saleId).then((sale) => setPanel(then === "ship" ? { kind: "ship", sales: [sale] } : { kind: "sale", sale }), failed),
    openUnit: (unitId, then) => void fetchUnits(typeof unitId === "string" ? [unitId] : unitId).then((units) => setPanel({ kind: then, units }), failed),
    act: async (run, done, undo) => {
      try {
        const result = await run();
        const back = undo?.(result);
        changed(back ? undefined : done);
        if (back) notify(done, undefined, ...undoToast(() => void actions.act(back.run, back.done)));
        return true;
      } catch (e) {
        failed(e as Error);
        return false;
      }
    },
    changed,
    full,
    onOpenShipment,
  };
  let node: ReactNode = null;
  if (panel?.kind === "unit") node = <StockDrawer key={panel.id} id={panel.id} pieces={panel.pieces} trade={actions} onClose={close} />;
  else if (panel?.kind === "sell") node = <SellDrawer units={panel.units} onClose={close} onDone={(s) => finish(`已记卖出 ${s.units.length} 件`)} />;
  else if (panel?.kind === "list")
    node = <ListDrawer units={panel.units} onClose={close} onDone={() => { onSelectionDone?.(); changed(); }} onEdited={(n) => finish(`已改好 ${n} 件的挂牌价和渠道`)} />;
  else if (panel?.kind === "writeoff") node = <WriteOffDrawer units={panel.units} onClose={close} onDone={() => finish(`已出库 ${panel.units.length} 件`)} />;
  else if (panel?.kind === "cost") node = <FillCostDrawer units={panel.units} onClose={close} onDone={(n) => finish(`已补 ${n} 单的金额`)} />;
  else if (panel?.kind === "ship") node = <ShipDrawer sales={panel.sales} onClose={close} onDone={(n) => finish(n > 1 ? `已记 ${n} 笔发货` : "已记发货")} />;
  else if (panel?.kind === "sale") node = <SaleDrawer key={panel.sale.id} sale={panel.sale} trade={actions} onClose={close} />;
  else if (panel?.kind === "mail") node = <MailCheckDrawer onClose={close} onDone={finish} onKept={() => changed()} onOpenOrder={onOpenShipment && ((id) => { close(); onOpenShipment(id); })} />;
  else if (panel?.kind === "prices" && full) node = <FillPricesDrawer onClose={close} onDone={finish} />;
  else if (panel?.kind === "names" && full) node = <NamesDrawer onClose={close} onDone={finish} />;
  else if (panel?.kind === "dups" && full) node = <DuplicateDrawer onClose={close} onDone={finish} />;
  else if (panel?.kind === "fees" && full) node = <ForwarderFeeDrawer onClose={close} onDone={finish} />;
  else if (panel?.kind === "batchsell") node = <BatchSellDrawer unitIds={panel.unitIds} full={full} onClose={close} onDone={finish} />;
  return { ...actions, panel: node };
}
