/**
 * 登录后的两种外壳（v3.1）：老板和成员是看板，帮手是 HelperShell。各成一个文件，
 * 帮手的手机不用下载老板的页面。loadBoard 单独导出，main.tsx 用它提前下载。
 */
import { readBoardView } from "../lib/boardNav.ts";
import { lazyView, loadPages } from "./lazyView.tsx";

/** 打开看板先看到的是不是首页（不是上次停的别的页面，也不是某一单的详情）。 */
export const opensHome = () => !location.hash && readBoardView() === "home";

/** 先看到的是别的页面，就连那页一起读好再显示：先画「加载中…」的话，React 会让它至少停 0.3 秒。 */
export const loadBoard = async () => {
  const app = await import("../App.tsx");
  if (!opensHome()) await loadPages();
  return app;
};
export const BoardApp = lazyView(loadBoard, (m) => m.default);
export const HelperShell = lazyView(() => import("../helper/HelperShell.tsx"), (m) => m.HelperShell);
