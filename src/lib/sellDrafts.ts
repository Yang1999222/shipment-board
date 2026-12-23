/** 「分别卖出」窗口填到一半的内容：和补价格一样只放在内存里，关窗口、切页面都还在；刷新就没了。 */
import { useSyncExternalStore } from "react";
import type { SoldState } from "../../shared/contracts/stock.ts";
import type { SellRowDraft } from "../../shared/domain/batchSell.ts";

/** 从库存页勾选进来（picked）和从首页补记（backfill）默认值不同，日期和状态分开记。 */
export type SellMode = "picked" | "backfill";
export type SellShared = { channelId?: string; day?: string; state?: SoldState };
export type SellDrafts = { shared: Partial<Record<SellMode, SellShared>>; rows: Record<string, SellRowDraft> };

let drafts: SellDrafts = { shared: {}, rows: {} };
const listeners = new Set<() => void>();
function put(next: SellDrafts) {
  drafts = next;
  for (const on of listeners) on();
}

export const readSellDrafts = () => drafts;
export const setSellRow = (key: string, patch: Partial<SellRowDraft>) => put({ ...drafts, rows: { ...drafts.rows, [key]: { ...(drafts.rows[key] ?? { price: "", fee: "", ship: "" }), ...patch } } });
export const setSellShared = (mode: SellMode, patch: SellShared) => put({ ...drafts, shared: { ...drafts.shared, [mode]: { ...drafts.shared[mode], ...patch } } });
/** 存好的行去掉；日期和状态也回到默认，免得下一批沿用上一批的日期。 */
export function dropSold(mode: SellMode, keys: readonly string[]) {
  const gone = new Set(keys);
  put({ shared: { ...drafts.shared, [mode]: undefined }, rows: Object.fromEntries(Object.entries(drafts.rows).filter(([k]) => !gone.has(k))) });
}
const subscribe = (on: () => void) => {
  listeners.add(on);
  return () => void listeners.delete(on);
};
export const useSellDrafts = () => useSyncExternalStore(subscribe, readSellDrafts, readSellDrafts);
