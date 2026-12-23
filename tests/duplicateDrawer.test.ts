/** v3.7 重复的订单抽屉：默认选哪张、并排写什么、一组不行不耽误别的组。数据全是编的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuplicateDrawer } from "../src/components/tidy/DuplicateDrawer.tsx";
import { chooseInto, defaultChoice, DUPLICATES_KEY, factsOf, mergeOrders, mergesOf, mergeSummary } from "../src/lib/duplicatesApi.ts";
import type { DuplicateGroup, DuplicateOrder } from "../shared/contracts/duplicates.ts";

const order = (id: string, over: Partial<DuplicateOrder> = {}): DuplicateOrder => ({ id, orderNo: "250-9400001-1000001", platform: "Amazon.co.jp", status: "运输中", name: "DEMO 保温杯", quantity: 1, amount: "3000", currency: "JPY", packages: 1, trackingNos: ["JD9400000001"], into: null, createdDay: "2026-12-01", source: "manual", traded: 0, recommended: false, ...over });
const group = (key: string, over: Partial<DuplicateOrder> = {}): DuplicateGroup => ({ key, orderNo: "250-9400001-1000001", orders: [order(`${key}a`, { recommended: true, packages: 0, trackingNos: [] }), order(`${key}b`, { source: "mail", into: `${key}a`, quantity: 7, amount: null, currency: null, ...over })] });
const show = (groups: DuplicateGroup[]) => {
  const qc = new QueryClient();
  qc.setQueryData(DUPLICATES_KEY, groups);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(DuplicateDrawer, { onClose: () => {}, onDone: () => {} })));
};
afterEach(() => vi.unstubAllGlobals());

describe("重复的订单抽屉", () => {
  it("默认留推荐的那张，件数也照它；几张单不一样的地方标出来，平台一样不写", () => {
    const g = group("g");
    expect(mergesOf(g, defaultChoice(g))).toEqual([{ keepId: "ga", dropIds: ["gb"], itemsFrom: "ga" }]);
    expect(factsOf(g, g.orders[1]!)).toEqual([
      { what: "来源", text: "邮件自动建", differs: false },
      { what: "状态", text: "运输中", differs: false },
      { what: "件数", text: "7 件", differs: true },
      { what: "价格", text: "没填", differs: true },
      { what: "包裹", text: "JD9400000001", differs: true },
    ]);
    expect(factsOf(group("g", { platform: "邮件导入" }), order("x")).map((f) => f.what)).toContain("平台");
  });

  it("画得出来：组数、来源、件数、卖过的提示；没有时写没有", () => {
    const html = show([group("g"), group("h", { traded: 2 })]);
    for (const text of ["合并这 2 组", "手动录入", "邮件自动建", "7 件", "3,000 JPY", "不是重复的", "留着", "合进第 1 张", "商品和件数照这张", "有 2 件上过架或卖过", "最近删除"]) expect(html).toContain(text);
    expect(html.match(/type="radio"[^>]*checked=""/g)).toHaveLength(2);
    expect(html).not.toContain("像是分开买的");
    expect(show([])).toContain("没有重复的订单");
  });

  it("一组里能留几张：改去向时，被合进的那张自动留着，原来合进来的跟着走", () => {
    const g: DuplicateGroup = { key: "g", orderNo: "x", orders: [order("a", { recommended: true }), order("b", { recommended: true, name: "DEMO 台灯" }), order("c", { source: "mail", into: "b" })] };
    const first = defaultChoice(g);
    expect(mergesOf(g, first)).toEqual([{ keepId: "b", dropIds: ["c"], itemsFrom: "b" }]);
    expect(mergesOf(g, chooseInto(first, "b", "a"))).toEqual([{ keepId: "a", dropIds: ["b", "c"], itemsFrom: "a" }]);
    expect(mergesOf(g, chooseInto(first, "b", "c"))).toEqual([{ keepId: "c", dropIds: ["b"], itemsFrom: "c" }]);
    expect(mergesOf(g, chooseInto(first, "c", null))).toEqual([]);
    expect(show([g])).toContain("有 2 张像是分开买的，都留着");
  });

  it("默认一张都不合的组：不勾、按钮点不了，说清为什么", () => {
    const html = show([group("g", { into: null, source: "manual" })]);
    expect(html).toContain("没有选要合并的");
    expect(html).toContain("先都留着");
    expect(html).not.toMatch(/type="checkbox"[^>]*checked=""/);
  });

  it("一组一组发；有一组不行，别的照样合好", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { keepId: string };
      sent.push(body);
      return body.keepId === "ga"
        ? new Response(JSON.stringify({ ok: false, message: "没有合并：件数不够放" }), { status: 409 })
        : new Response(JSON.stringify({ ok: true, keepId: body.keepId, merged: 1, filled: [], differs: [], notes: [] }));
    });
    const steps: number[] = [];
    const r = await mergeOrders([{ group: group("g"), choice: { ...defaultChoice(group("g")), itemsFrom: { ga: "gb" } } }, { group: group("h"), choice: defaultChoice(group("h")) }], (n) => steps.push(n));
    expect(sent).toEqual([{ keepId: "ga", itemsFrom: "gb", dropIds: ["gb"] }, { keepId: "ha", itemsFrom: "ha", dropIds: ["hb"] }]);
    expect(r).toMatchObject([{ key: "g", ok: false, message: "没有合并：件数不够放" }, { key: "h", ok: true }]);
    expect(steps).toEqual([1, 2]);
    expect(mergeSummary(r)).toBe("已合并 1 组重复的订单，1 组没合并");
  });
});
