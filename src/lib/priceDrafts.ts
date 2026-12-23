/** 补价格窗口填到一半的内容：只放在内存里，关掉窗口、切页面、从首页换到库存页都还在；刷新就没了。 */
import { useSyncExternalStore } from "react";
import type { PriceDrafts } from "../../shared/domain/orderPaste.ts";

let drafts: PriceDrafts = {};
const listeners = new Set<() => void>();

export const readPriceDrafts = () => drafts;
export function setPriceDrafts(next: PriceDrafts) {
  drafts = next;
  for (const on of listeners) on();
}
/** 存好的去掉。 */
export function dropPriceDrafts(orderIds: readonly string[]) {
  const gone = new Set(orderIds);
  setPriceDrafts(Object.fromEntries(Object.entries(drafts).filter(([id]) => !gone.has(id))));
}
const subscribe = (on: () => void) => {
  listeners.add(on);
  return () => void listeners.delete(on);
};
export const usePriceDrafts = () => useSyncExternalStore(subscribe, readPriceDrafts, readPriceDrafts);
