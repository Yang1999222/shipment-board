/** 记退款的表单（v3.13.0）：先选好哪种币、一键填全额。 */
import type { StockUnitView } from "../../shared/contracts/stock.ts";
import type { RefundHint } from "../../shared/contracts/refundMail.ts";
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

export type RefundStart = { amount: string; currency: string; day: string; note: string; picked: string[]; back: boolean | null };

/** 照退款信先填好：信里没说是哪几件的，只有一件就选它，几件的留给人选。退税费、差价的货还在手上。 */
export function startFromMail(hint: RefundHint, units: readonly StockUnitView[]): RefundStart {
  const said = units.filter((u) => hint.unitIds.includes(u.id)).map((u) => u.id);
  return { amount: hint.amount, currency: hint.currency, day: hint.day, note: hint.reason ?? "", picked: said.length ? said : units.length === 1 ? [units[0]!.id] : [], back: hint.kept ? false : null };
}

export const hintMoney = (hint: Pick<RefundHint, "amount" | "currency">) => `${Number(hint.amount).toLocaleString("zh-CN")} ${hint.currency}`;
/** 信里怎么说的；还没到账的写明白 */
export const hintSaid = (hint: Pick<RefundHint, "done">) => (hint.done ? "信里说已经退了" : "信里说收到货以后会退，还没到账");
