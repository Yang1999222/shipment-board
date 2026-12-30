/** v3.18.0 首页「录入与运维」快捷入口：四个按钮去对的地方，到了就能填。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { HomeQuickEntry } from "../src/components/HomeQuickEntry.tsx";
import { HomeToday } from "../src/components/HomeToday.tsx";
import { takeFreshPage } from "../src/lib/freshPage.ts";
import { presetTools, takeTools } from "../src/lib/toolsNav.ts";
import { ToolsPage } from "../src/pages/ToolsPage.tsx";

const none = (() => {}) as never;
const draw = (node: ReactElement) => renderToStaticMarkup(h(QueryClientProvider, { client: new QueryClient() }, node));
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
const tools = () => draw(h(ToolsPage, { apiOnline: true, orders: [], shipments: [], preferredOrderId: null, data: {}, actions: {} } as never));

afterEach(() => {
  takeTools();
  takeFreshPage("tools");
});

describe("首页的「录入与运维」", () => {
  it("四个入口加「打开整页」，放在工作待办下面", () => {
    const home = draw(h(HomeToday, { apiOnline: true, tasks: [], shipments: [], receive: {}, notify: none, onOpenView: none, onOpenShipment: none, onOpenUncategorized: none, onOrdersChanged: none, onTasksChanged: none } as never));
    const card = home.slice(home.indexOf('aria-labelledby="home-quick-title"'));
    expect(home.indexOf("home-work-title")).toBeLessThan(home.indexOf("home-quick-title"));
    expect(buttons(card).slice(0, 5)).toEqual(["打开整页", "新建运单记录", "导入表格", "粘贴邮件文本", "运维工具"]);
  });

  it("服务没连上时，要连着才能用的「导入表格」点不了", () => {
    const html = draw(h(HomeQuickEntry, { apiOnline: false, onOpenView: none }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>导入表格</);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>新建运单记录</);
  });

  it("带着去哪儿打开那一页：重新打开，表单已经在了；只用一次", () => {
    expect(tools()).toContain("点上方入口开始录入");
    presetTools({ form: "manual" });
    expect(takeFreshPage("tools")).toBe(true);
    expect(tools()).toContain('id="tools-manual-heading"');
    expect(tools()).toContain("点上方入口开始录入");
    presetTools({ form: "import" });
    expect(tools()).toContain('id="import-heading"');
  });

  it("首页选好的表格，到了那边直接打开预览", () => {
    const file = new File(["订单号\n250-0000001-0000001"], "demo.csv");
    presetTools({ file });
    expect(takeTools()).toEqual({ file });
    expect(takeTools()).toEqual({});
  });
});
