import type { BoardViewId } from "./boardNav.ts";

/**
 * 带着目标跳过去的页面（v3.4.0）：比如首页点「占用资金」去库存只看在库的。
 * 去过的页面留在后台，回来还是原样；带着目标去时要重新打开，才会按新的目标显示。
 */
const fresh = new Set<BoardViewId>();

export const markFreshPage = (view: BoardViewId) => void fresh.add(view);

/** 取一次就清掉。 */
export const takeFreshPage = (view: BoardViewId) => fresh.delete(view);
