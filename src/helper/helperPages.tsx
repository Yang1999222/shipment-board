/**
 * 帮手能打开的页面（v3.1）。「我的账号」在外壳里，这里登记今天要处理、库存和卖出。
 *
 * 再加一页：用 lazy 引入，在 HELPER_PAGES 里加一行；View 写 null 就显示「这个页面还在做」。
 * 一定要用 lazy：直接 import 会让帮手一打开就下载这些页面。
 * 都传 full={false}：不画出库、补成本、利润汇总这些帮手用不了的东西。
 */
import { lazy, type ComponentType } from "react";
import { SalesImportButton } from "../components/SalesImportButton.tsx";

export type HelperPageProps = {
  /** 底部的结果提示，和看板的 actions.notify 用法一样 */
  onNotify: (text: string, tone?: "ok" | "error") => void;
};

export type HelperPage = {
  id: "today" | "stock" | "sales";
  label: string;
  /** null = 还没接入，显示「这个页面还在做」 */
  View: ComponentType<HelperPageProps> | null;
};

const HelperToday = lazy(() => import("./HelperToday.tsx").then((m) => ({ default: m.HelperToday })));
const StockPage = lazy(() => import("../pages/StockPage.tsx").then((m) => ({ default: m.StockPage })));
const SalesPage = lazy(() => import("../pages/SalesPage.tsx").then((m) => ({ default: m.SalesPage })));

function HelperStock({ onNotify }: HelperPageProps) {
  return <StockPage apiOnline notify={onNotify} full={false} />;
}

function HelperSales({ onNotify }: HelperPageProps) {
  return <SalesPage importButton={<SalesImportButton />} apiOnline notify={onNotify} full={false} />;
}

export const HELPER_PAGES: HelperPage[] = [
  { id: "today", label: "今天要处理", View: HelperToday },
  { id: "stock", label: "库存", View: HelperStock },
  { id: "sales", label: "卖出", View: HelperSales },
];
