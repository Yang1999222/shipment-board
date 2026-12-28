/** 记退款的表单（v3.13.0）：先选好哪种币、一键填全额。 */
import type { StockUnitView } from "../../shared/contracts/stock.ts";
import type { RefundView } from "../../shared/domain/refund.ts";
import { startCurrency } from "./orderPoints.ts";

/** 能记退款的件：订单取消、改少以后多出来的不算 */
export const refundable = (units: readonly StockUnitView[]) => units.filter((u) => !u.surplus);

export function refundCurrency(units: readonly StockUnitView[]): string {
  return startCurrency({ currency: units.find((u) => u.paid)?.paid?.currency ?? null, platform: units[0]?.platform ?? "" });
}

/** 选中的几件一共付了多少，减掉它们已经退过的；币种不一样、有一件没填金额的说不准，返回空 */
export function fullRefund(units: readonly StockUnitView[], picked: readonly string[], currency: string, refunds: readonly RefundView[]): string {
  const list = units.filter((u) => picked.includes(u.id));
  if (!list.length || list.some((u) => u.paid?.currency !== currency)) return "";
  // 一笔退几件的，每件分到多少这里看不到：和选中的有交集就说不准
  if (refunds.some((r) => r.units.some((u) => picked.includes(u.id)))) return "";
  const digits = ["JPY", "KRW"].includes(currency) ? 0 : 2;
  const sum = list.reduce((n, u) => n + Number(u.paid!.amount), 0);
  return sum > 0 ? String(Number(sum.toFixed(digits))) : "";
}
