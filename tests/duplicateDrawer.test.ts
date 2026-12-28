/** v3.7 重复的订单抽屉：默认选哪张、并排写什么、一组不行不耽误别的组。数据全是编的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuplicateDrawer } from "../src/components/tidy/DuplicateDrawer.tsx";
import { amountHint, defaultChoice, dropsOf, DUPLICATES_KEY, factsOf, mergeOrders, mergeSummary, separateWhy, setRole } from "../src/lib/duplicatesApi.ts";
import type { DuplicateGroup, DuplicateOrder } from "../shared/contracts/duplicates.ts";

const order = (id: string, over: Partial<DuplicateOrder> = {}): DuplicateOrder => ({ id, orderNo: "250-9400001-1000001", platform: "Amazon.co.jp", status: "运输中", name: "DEMO 保温杯", quantity: 1, amount: "3000", currency: "JPY", packages: 1, trackingNos: ["JD9400000001"], separate: false, createdDay: "2026-12-01", source: "manual", traded: 0, recommended: false, ...over });
const group = (key: string, over: Partial<DuplicateOrder> = {}): DuplicateGroup => ({ key, orderNo: "250-9400001-1000001", orders: [order(`${key}a`, { recommended: true, packages: 0, trackingNos: [] }), order(`${key}b`, { source: "mail", quantity: 7, amount: null, currency: null, ...over })] });
const show = (groups: DuplicateGroup[]) => {
  const qc = new QueryClient();
  qc.setQueryData(DUPLICATES_KEY, groups);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(DuplicateDrawer, { onClose: () => {}, onDone: () => {} })));
};
afterEach(() => vi.unstubAllGlobals());

describe("重复的订单抽屉", () => {
  it("默认留推荐的那张，件数也照它；几张单不一样的地方标出来，平台一样不写", () => {
    const g = group("g");
    expect(defaultChoice(g)).toEqual({ keepId: "ga", itemsFrom: "ga", separateIds: [] });
    expect(dropsOf(g, defaultChoice(g))).toEqual(["gb"]);
    expect(factsOf(g, g.orders[1]!)).toEqual([
      { what: "来源", text: "邮件自动建", differs: false },
      { what: "状态", text: "运输中", differs: false },
      { what: "件数", text: "7 件", differs: true },
      { what: "价格", text: "没填", differs: true },
      { what: "包裹", text: "JD9400000001", differs: true },
    ]);
    expect(factsOf(group("g", { platform: "邮件导入" }), order("x")).map((f) => f.what)).toContain("平台");
  });

  it("商品照另一张、两张金额不一样：写明合好以后金额是哪个", () => {
    const g: DuplicateGroup = { key: "m", orderNo: "x", orders: [order("a", { amount: "4000" }), order("b", { amount: "24000" })] };
    expect(amountHint(g, { keepId: "a", itemsFrom: "b", separateIds: [] })).toContain("金额还是保留那张的 4,000 JPY（第 2 张写的是 24,000 JPY）");
    expect(amountHint(g, { keepId: "b", itemsFrom: "b", separateIds: [] })).toBe("");
    expect(amountHint({ ...g, orders: [g.orders[0]!, order("b", { amount: null })] }, { keepId: "a", itemsFrom: "b", separateIds: [] })).toBe("");
  });

  it("画得出来：组数、来源、件数、卖过的提示；没有时写没有", () => {
    const html = show([group("g"), group("h", { traded: 2 })]);
    for (const text of ["合并这 2 组", "手动录入", "邮件自动建", "7 件", "3,000 JPY", "不是重复的", "保留这张", "合掉", "分开留着", "商品和件数照这张", "有 2 件上过架或卖过", "最近删除"]) expect(html).toContain(text);
    expect(html.match(/type="radio"[^>]*checked=""/g)).toHaveLength(2);
    expect(html).not.toContain("像是一个订单买了两样东西");
    expect(show([])).toContain("没有重复的订单");
  });

  /** 两张手录的是两样东西，邮件那张是重复的 */
  const three: DuplicateGroup = { key: "t", orderNo: "x", orders: [order("a", { recommended: true }), order("b", { name: "DEMO 台灯", trackingNos: ["JD9400000002"], separate: true }), order("c", { source: "mail", packages: 0, trackingNos: [] })] };

  it("像是分开买的默认分开留着，写明为什么；不放进合掉的里", () => {
    const c = defaultChoice(three);
    expect(c).toEqual({ keepId: "a", itemsFrom: "a", separateIds: ["b"] });
    expect(dropsOf(three, c)).toEqual(["c"]);
    expect(show([three])).toContain("商品和运单号都不一样，像是一个订单买了两样东西");
    expect(separateWhy({ ...three, orders: [order("a", { recommended: true, trackingNos: [] }), three.orders[1]!] }, three.orders[1]!)).toContain("商品和金额都不一样");
    // 件数只能照保留的、合掉的：分开留着的没有这个选项
    expect(show([three]).match(/type="radio"/g)).toHaveLength(2);
  });

  it("改一张怎么办：总有一张是保留的，件数跟着走", () => {
    const c = defaultChoice(three);
    expect(setRole(three, c, "b", "keep")).toEqual({ keepId: "b", itemsFrom: "b", separateIds: ["a"] });
    expect(setRole(three, c, "c", "keep")).toEqual({ keepId: "c", itemsFrom: "c", separateIds: ["b"] });
    expect(setRole(three, c, "a", "drop")).toEqual({ keepId: "c", itemsFrom: "c", separateIds: ["b"] });
    expect(setRole(three, { ...c, itemsFrom: "c" }, "c", "separate")).toEqual({ keepId: "a", itemsFrom: "a", separateIds: ["b", "c"] });
    const two = group("g");
    expect(setRole(two, defaultChoice(two), "ga", "separate")).toEqual({ keepId: "gb", itemsFrom: "gb", separateIds: ["ga"] });
    // 换成保留已取消的那张：商品和件数还照没取消的，不然合完整单就取消了
    const dead: DuplicateGroup = { ...two, orders: [two.orders[0]!, { ...two.orders[1]!, status: "已取消" }] };
    expect(setRole(dead, defaultChoice(dead), "gb", "keep")).toEqual({ keepId: "gb", itemsFrom: "ga", separateIds: [] });
  });

  it("全部分开留着：不合并，等于点了「不是重复的」", async () => {
    const g: DuplicateGroup = { ...three, orders: three.orders.slice(0, 2) };
    expect(show([g])).toContain("分开留着，以后不再问");
    expect(show([g, group("h")])).toContain("合并 1 组，分开留 1 组");
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push([url, JSON.parse(String(init.body))]);
      return new Response(JSON.stringify({ ok: true, changed: 2 }));
    });
    const r = await mergeOrders([{ group: g, choice: defaultChoice(g) }]);
    expect(sent).toEqual([[expect.stringContaining("/api/orders/duplicates/keep"), { orderIds: ["a", "b"] }]]);
    expect(mergeSummary(r)).toBe("1 组分开留着");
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
    const r = await mergeOrders([{ group: group("g"), choice: { ...defaultChoice(group("g")), itemsFrom: "gb" } }, { group: group("h"), choice: defaultChoice(group("h")) }], (n) => steps.push(n));
    expect(sent).toEqual([{ keepId: "ga", itemsFrom: "gb", dropIds: ["gb"], separateIds: [] }, { keepId: "ha", itemsFrom: "ha", dropIds: ["hb"], separateIds: [] }]);
    expect(r).toMatchObject([{ key: "g", ok: false, message: "没有合并：件数不够放" }, { key: "h", ok: true }]);
    expect(steps).toEqual([1, 2]);
    expect(mergeSummary(r)).toBe("已合并 1 组重复的订单，1 组没合并");
  });
});
