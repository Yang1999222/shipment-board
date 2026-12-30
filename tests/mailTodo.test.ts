/** v3.15.0 在信上标「要处理」进了待办的，主界面和待办清单都能点开那封信；核实队列里没放进来的信只写几封。数据全是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailRef } from "../shared/contracts/mailRef.ts";
import { HomeToday } from "../src/components/HomeToday.tsx";
import { ReviewAutoPanel } from "../src/components/ReviewAutoPanel.tsx";
import { TodayTasks } from "../src/components/TodayTasks.tsx";
import { mailRefsKey } from "../src/lib/mailRefs.ts";
import type { ReviewAuto } from "../src/lib/reviewApi.ts";
import type { ApiTask } from "../src/lib/tasksApi.ts";

const none = () => {};
const draw = (el: ReactElement, client = new QueryClient()) => renderToStaticMarkup(h(QueryClientProvider, { client }, el));
const task = (id: string, over: Partial<ApiTask> = {}): ApiTask => ({
  id, type: "manual", title: `DEMO 事 ${id}`, objectType: null, objectId: null, kind: null, dueAt: null, status: "open", source: "manual", sourceRecordId: null, createdAt: "2026-12-28T01:00:00Z", completedAt: null, ...over,
});
/** 在信上标「要处理」建的：算货物的事，挂在那封信上 */
const letter = task("t1", { title: "处理这封信：DEMO 包裹要补资料", kind: "goods", objectType: "source_record", objectId: "m1", sourceRecordId: "m1", source: "mail" });

describe("主界面的工作待办", () => {
  beforeEach(() => void vi.stubGlobal("localStorage", { getItem: () => null, setItem: none }));
  afterEach(() => void vi.unstubAllGlobals());

  const work = (tasks: ApiTask[], over = {}) => draw(h(HomeToday, { apiOnline: true, tasks, shipments: [], receive: {}, notify: none, onOpenView: none, onOpenShipment: none, onOpenMail: none, onOpenUncategorized: none, onOrdersChanged: none, onTasksChanged: none, ...over })).match(/<ul class="home-work">.*?<\/ul>/)![0];

  it("信上来的也列出来，后面有「看信」；别的货物的事不列，工作的事没有「看信」", () => {
    const list = work([letter, task("t2", { kind: "work", title: "DEMO 交房租" }), task("t3", { kind: "goods", objectType: "package", objectId: "p1", title: "DEMO 催转运商" })]);
    expect(list).toContain("处理这封信：DEMO 包裹要补资料");
    expect(list).toContain("DEMO 交房租");
    expect(list).not.toContain("DEMO 催转运商");
    expect([...list.matchAll(/<button[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => [m[1], m[2]])).toEqual([["看信：处理这封信：DEMO 包裹要补资料", "看信"]]);
  });

  it("看不了信的人：待办照列，不给「看信」", () => {
    const list = work([letter], { onOpenMail: undefined });
    expect(list).toContain("处理这封信：DEMO 包裹要补资料");
    expect(list).not.toContain("<button");
  });
});

describe("待办清单", () => {
  const ref: MailRef = { id: "m1", subject: "DEMO 包裹要补资料", sender: "service@post.example", at: "2026-12-27T03:00:00Z", hasText: false, boxes: ["qq"], messageId: null };
  const page = (over = {}) => {
    const client = new QueryClient();
    client.setQueryData(mailRefsKey({ mails: ["m1"] }), { mails: { m1: ref }, orders: {} });
    return draw(h(TodayTasks, { tasks: [letter], reviewItems: [], shipments: [], apiOnline: true, onChanged: none, onOpenMail: none, ...over } as never), client);
  };

  it("信上来的给「看这封信」：原信在那一页看，这里不再说「没存原文」，去邮箱找的还在", () => {
    const html = page();
    expect(html).toMatch(/<button[^>]*class="nt-open"[^>]*>看这封信/);
    expect(html).not.toMatch(/没存原文|看原信/);
    expect(html).toContain("QQ 邮箱找");
  });

  it("没有「收到的邮件」可去的地方不给这个按钮", () => {
    expect(page({ onOpenMail: undefined })).not.toContain("看这封信");
  });
});

describe("核实队列里自动收好的", () => {
  const panel = (over: Partial<ReviewAuto>, props = {}) => {
    const client = new QueryClient();
    client.setQueryData(["review-auto", 1], { days: 30, linked: { total: 0, items: [] }, settled: { total: 0, items: [] }, skipped: { total: 0, items: [] }, ...over } satisfies ReviewAuto);
    return draw(h(ReviewAutoPanel, { stamp: 1, onOpenMail: none, ...props }), client);
  };

  it("没单号没放进来的只写几封，点了去「收到的邮件」看，不在这里再列一遍", () => {
    const html = panel({ skipped: { total: 19, items: [{ subject: "DEMO 没写单号的", at: "2026-12-20T03:00:00Z", source: "qq_mail" }] } });
    expect(html).toContain("最近 30 天自动收好 19 封");
    expect(html).toMatch(/<button[^>]*>最近 30 天有 19 封信里没有单号，没放进来。去「收到的邮件」里看没认出来的<\/button>/);
    expect(html).not.toContain("DEMO 没写单号的");
  });

  it("看不了信的人只写几封，不给点", () => {
    const html = panel({ skipped: { total: 19, items: [] } }, { onOpenMail: undefined });
    expect(html).toContain("<p>最近 30 天有 19 封信里没有单号，没放进来。</p>");
  });

  it("没有这种信就不写这一行；什么都没收好的整块不画", () => {
    const html = panel({ linked: { total: 1, items: [{ subject: "DEMO 发货了", at: "2026-12-20T03:00:00Z", orderId: "o1", packageId: "p1" }] } });
    expect(html).toContain("DEMO 发货了");
    expect(html).not.toContain("没放进来");
    expect(panel({})).toBe("");
  });
});
