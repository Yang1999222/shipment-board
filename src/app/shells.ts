/**
 * 登录后的两种外壳（v3.1）：老板和成员是看板，帮手是 HelperShell。各成一个文件，
 * 帮手的手机不用下载老板的页面。loadBoard 单独导出，main.tsx 用它提前下载。
 */
import { lazy } from "react";

export const loadBoard = () => import("../App.tsx");
export const BoardApp = lazy(loadBoard);
export const HelperShell = lazy(() => import("../helper/HelperShell.tsx").then((m) => ({ default: m.HelperShell })));
