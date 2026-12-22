/**
 * 帮手能打开的页面（v3.1）。「我的账号」在外壳里，这里只登记库存和卖出。
 *
 * 接入一页只改两处：上面 import 一行 lazy，再把那一行的 View 从 null 换成懒加载组件。例如：
 *
 *   import { lazy } from "react";
 *   { id: "stock", label: "库存", View: lazy(() => import("../pages/StockPage.tsx").then((m) => ({ default: m.StockPage }))) },
 *
 * 页面还要别的参数时包一层小组件再登记。页面里用 useIsHelper()（./role.ts）知道现在是不是帮手。
 * 一定要用 lazy：直接 import 会让帮手一打开就下载这两页。
 */
import type { ComponentType } from "react";

export type HelperPageProps = {
  /** 底部的结果提示，和看板的 actions.notify 用法一样 */
  onNotify: (text: string, tone?: "ok" | "error") => void;
};

export type HelperPage = {
  id: "stock" | "sales";
  label: string;
  /** null = 还没接入，显示「这个页面还在做」 */
  View: ComponentType<HelperPageProps> | null;
};

export const HELPER_PAGES: HelperPage[] = [
  { id: "stock", label: "库存", View: null },
  { id: "sales", label: "卖出", View: null },
];
