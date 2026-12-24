/** 数据整理的单子：点了「先不管」，数还不准的那句要留着。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { TidyHidden, TidyItem, TidyKind } from "../shared/domain/tidy.ts";
import { TidyPanel } from "../src/components/TidyPanel.tsx";
import { TIDY_KEY } from "../src/lib/tidyApi.ts";

afterEach(() => vi.unstubAllGlobals());

function show(items: TidyItem[], hidden: TidyHidden, missed: TidyKind[] = []): string {
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(hidden), setItem: () => {} });
  const client = new QueryClient();
  client.setQueryData(TIDY_KEY, { items, missed });
  return renderToString(createElement(QueryClientProvider, { client }, createElement(TidyPanel, { onOpen: () => {} }))).replaceAll("<!-- -->", "");
}

const mail: TidyItem = { kind: "mail", total: 2, extra: 6 };
const price: TidyItem = { kind: "price", total: 3 };

it("前两项收起来了，件数和资金不准这句还在，也说清楚去哪找回来", () => {
  expect(show([mail, price], {})).toContain("件数和占用资金现在不准。从第一项开始");
  const some = show([mail, price], { mail: 2 });
  expect(some).toContain("件数和占用资金现在不准");
  expect(some).toContain("另有 1 项先不管了");
  expect(some).not.toContain("从第一项开始");
  const none = show([mail], { mail: 2 });
  expect(none).toContain("件数和占用资金现在不准");
  expect(none).toContain("有 1 项数据整理先不管了");
});

it("收起来的不影响件数和资金时，不说不准", () => {
  expect(show([price], { price: 3 })).not.toContain("不准");
  expect(show([mail, price], { price: 3 })).toContain("从第一项开始");
  expect(show([], {})).toBe("");
});

it("没数出来的那一项写明白，别的照常；只有它时也不能什么都不显示", () => {
  const html = show([mail, price], {}, ["dup"]);
  expect(html).toContain("这一项没数出来，稍后再试");
  // 顺序不变：件数、重复的单、价格
  const at = ["2 单的件数", "重复的订单", "3 单没填价格"].map((t) => html.indexOf(t));
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(at[0]).toBeGreaterThan(0);
  expect(html.match(/btn-primary/g)).toHaveLength(1);
  const only = show([], {}, ["review"]);
  expect(only).toContain("核实队列");
  expect(only).toContain("这一项没数出来，稍后再试");
  // 收起来的还是能找回来
  expect(show([price], { price: 3 }, ["mail"])).toContain("另有 1 项先不管了");
});
