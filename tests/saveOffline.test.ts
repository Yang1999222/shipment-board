/** 点了保存、看板却连不上：保存类接口都要回一个「没存上 + 中文原因」，不能抛出去——抛出去的话按钮会一直灰着、什么也不说。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Drawer } from "../src/components/stock/parts.tsx";
import { putOrderAllocations } from "../src/lib/allocationsApi.ts";
import { boardFetch, boardSend, OFFLINE_TEXT } from "../src/lib/boardFetch.ts";
import * as categories from "../src/lib/categoriesApi.ts";
import { restoreSystemEta } from "../src/lib/etaApi.ts";
import { addPackage, saveForwarding, saveInbound, saveRoute } from "../src/lib/forwardingApi.ts";
import * as google from "../src/lib/googleApi.ts";
import { saveOrderPoints } from "../src/lib/orderPoints.ts";
import * as tags from "../src/lib/tagsApi.ts";
import { addTaskLinks, removeTaskLink } from "../src/lib/taskLinksApi.ts";
import * as tasks from "../src/lib/tasksApi.ts";
import { createWarehouse, updateWarehouse, type WarehouseInput } from "../src/lib/warehousesApi.ts";

const fetchGives = (run: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(run));
const offline = () => fetchGives(async () => Promise.reject(new TypeError("Failed to fetch")));
afterEach(() => vi.unstubAllGlobals());

describe("连不上看板", () => {
  it("读：抛出的是中文，不是浏览器的英文", async () => {
    offline();
    await expect(boardFetch("/api/x")).rejects.toThrow(OFFLINE_TEXT);
  });

  it("自己取消的照原样抛，不说成连不上", async () => {
    fetchGives(async () => Promise.reject(new DOMException("stop", "AbortError")));
    await expect(boardFetch("/api/x")).rejects.toMatchObject({ name: "AbortError" });
    await expect(boardSend("/api/x")).rejects.toMatchObject({ name: "AbortError" });
  });

  it("服务端有回应时，boardSend 原样给回去", async () => {
    fetchGives(async () => new Response(JSON.stringify({ ok: false, message: "名字重了" }), { status: 409 }));
    const res = await boardSend("/api/x", { method: "POST" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, message: "名字重了" });
  });

  const wh = {} as WarehouseInput;
  const saves: Record<string, () => Promise<{ ok: boolean; message?: string }>> = {
    新建标签: () => tags.createTag("演示"),
    改标签: () => tags.updateTag("t", { name: "演示" }),
    删标签: () => tags.deleteTag("t"),
    标签排序: () => tags.reorderTags(["t"]),
    给单打标签: () => tags.setOrderTags("o", ["t"]),
    批量打标签: () => tags.applyTag("t", ["o"], true),
    常用标签: () => tags.addShippingPresets(),
    按词打标签: () => tags.autoApplyTags(),
    新建分类: () => categories.createCategory({ name: "演示" }),
    改分类: () => categories.updateCategory("c", { name: "演示" }),
    删分类: () => categories.deleteCategory("c"),
    合并分类: () => categories.mergeCategory("c", "d"),
    分类排序: () => categories.reorderCategories(null, ["c"]),
    批量归类: () => categories.applyCategory(["o"], "c"),
    给单归类: () => categories.setOrderCategory("o", "c"),
    看常用分类: () => categories.fetchPresetPreview(),
    加常用分类: () => categories.addCategoryPresets(),
    按词归类: () => categories.autoApplyCategories(),
    新建仓库: () => createWarehouse(wh),
    改仓库: () => updateWarehouse("w", wh),
    改转运商: () => saveForwarding("p", "myus", ""),
    改到货方式: () => saveRoute("p", "direct"),
    改重量: () => saveInbound("p", { weightKg: 1 }),
    加包裹: () => addPackage({ trackingNo: "DEMO0001", forwarder: null }),
    恢复估算: () => restoreSystemEta("o", 1),
    金额与积分: () => saveOrderPoints("o", { pointsUsed: "", pointsEarned: "", pointsStatus: "", preDiscountAmount: "" }),
    分配: () => putOrderAllocations("o", []),
    加文档链接: () => addTaskLinks("t", { urls: ["https://example.com/a"] }),
    新建待办: () => tasks.createTask({ title: "演示" }),
    完成待办: () => tasks.completeTask("t"),
    忽略待办: () => tasks.ignoreTask("t"),
    恢复待办: () => tasks.reopenTask("t"),
    改截止: () => tasks.setTaskDue("t", null),
    改待办类别: () => tasks.setTaskKind("t", "work"),
    谷歌客户端: () => google.saveGoogleClient("demo", "demo"),
    谷歌连接: () => google.startGoogleConnect(),
    谷歌断开: () => google.disconnectGoogle(),
    谷歌日历设置: () => google.saveGoogleCalendar({}),
    谷歌同步: () => google.syncGoogleCalendar(),
  };
  it.each(Object.entries(saves))("%s：回「没存上」和原因，不抛", async (_name, save) => {
    offline();
    expect(await save()).toMatchObject({ ok: false, message: OFFLINE_TEXT });
  });

  it("删文档链接：回 false，不抛", async () => {
    offline();
    expect(await removeTaskLink("l")).toBe(false);
  });
});

it("加包裹：服务端说了原因就写原因，不写「服务端返回 500」", async () => {
  fetchGives(async () => new Response(JSON.stringify({ ok: false, message: "演示：没存上" }), { status: 500 }));
  expect(await addPackage({ trackingNo: "DEMO0001", forwarder: null })).toMatchObject({ ok: false, message: "演示：没存上" });
});

describe("抽屉里没存上的原因", () => {
  const html = (error: string) => renderToStaticMarkup(createElement(Drawer, { title: "演示", onClose: () => {}, error, foot: createElement("button", null, "保存") } as Parameters<typeof Drawer>[0], "很长的正文"));
  it("写在底部按钮上面，不在会滚走的正文里", () => {
    const [body, foot] = html("演示：没存上").split("<footer");
    expect(body).not.toContain("演示：没存上");
    expect(foot).toMatch(/role="alert">演示：没存上<\/p><button>保存<\/button>/);
  });
  it("没有错就不多一行", () => {
    expect(html("")).not.toContain("alert");
  });
});
