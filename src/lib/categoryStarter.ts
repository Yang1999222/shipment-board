/** 「还没有分类」提示条：关掉以后这台电脑的浏览器里不再出现；清单和库存两处一起消失。 */
import { useSyncExternalStore } from "react";
import type { CategoriesData } from "./categoriesApi.ts";

const KEY = "wuliu-category-starter-off-v1";
type Store = Pick<Storage, "getItem" | "setItem">;

function store(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 存不了时（浏览器禁了存储）只在这次有效 */
let offNow = false;
const listeners = new Set<() => void>();

export function readStarterOff(s: Store | null = store()): boolean {
  try {
    return offNow || s?.getItem(KEY) === "1";
  } catch {
    return offNow;
  }
}

export function turnStarterOff(s: Store | null = store()): void {
  offNow = true;
  try {
    s?.setItem(KEY, "1");
  } catch {
    /* 只在这次有效 */
  }
  for (const f of listeners) f();
}

/** 从「数据整理」点进来的：以前关过也重新给看，不然清单里没有「一键加常用分类」。 */
export function turnStarterOn(s: (Store & Pick<Storage, "removeItem">) | null = store() as Storage | null): void {
  offNow = false;
  try {
    s?.removeItem(KEY);
  } catch {
    /* 只在这次有效 */
  }
  for (const f of listeners) f();
}

export function useStarterOff(): boolean {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => readStarterOff(),
    () => true,
  );
}

/** 有单、一个分类都没建、没关过，才提示。 */
export function shouldOfferStarter(data: CategoriesData | undefined, off: boolean): boolean {
  return Boolean(data && !off && data.total > 0 && data.categories.length === 0);
}
