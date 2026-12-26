/** 「要你办的」在页面上：首页一组、核实队列里的提示、看原文不带网址。数据全是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { BoardToday, TodoItem } from "../shared/contracts/stock.ts";
import { hideLinks, NEEDS_SAFETY } from "../shared/domain/needsAction.ts";
import { HomeToday } from "../src/components/HomeToday.tsx";
import { ReviewQueue } from "../src/components/ReviewQueue.tsx";
import { SourceOriginalPanel } from "../src/components/SourceOriginalPanel.tsx";
import { TodoPanel } from "../src/components/stock/TodoPanel.tsx";
import { Toast, undoToast } from "../src/components/Toast.tsx";
import type { ApiReviewItem } from "../src/lib/reviewApi.ts";
import { filterReviewCards } from "../src/lib/reviewCard.ts";
import { TIDY_KEY } from "../src/lib/tidyApi.ts";
import { boardKeys } from "../src/queries/boardData.ts";

const show = (el: ReactElement, client = new QueryClient()) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, el));
const row = (n: number, warning: string | null = null): TodoItem => ({
  kind: "needs", title: "上传清关资料或身份信息", detail: `MyUS · 转运单 ZY900000100${n} · 最近一封 2026-12-20 · 来过 2 封`, thumb: null, mail: { reviewIds: [`r${n}`, `q${n}`], warning },
});
const board = (needs: TodoItem[]): BoardToday => ({
  ok: true, day: "2026-12-21", todoTotal: needs.length + 1, oldUnsorted: 0, summary: null,
  todos: [{ kind: "needs", total: needs.length, items: needs }, { kind: "stale", total: 1, items: [{ kind: "stale", title: "DEMO 停更的", detail: "停更 5 天", thumb: null, packageId: "p", orderId: "o" }] }],
});
const none = () => {};
const panel = (d: BoardToday) => show(createElement(TodoPanel, { today: d, trade: { act: async () => true } as never, onOpenShipment: none, onOpenReview: none, goStock: none, goSales: none }));

it("首页：有要办的就先看到它，一行一个编号，固定写一句从哪里进去办", () => {
  const html = panel(board([row(1, "发件人是 customs-upload.example，先问转运商客服再传"), row(2)]));
  expect(html).toContain('aria-pressed="true">要你办的<small>2</small>');
  expect(html).toContain(`${NEEDS_SAFETY}。`);
  expect(html).toContain("转运单 ZY9000001001 · 最近一封 2026-12-20 · 来过 2 封");
  expect(html).toContain("发件人是 customs-upload.example，先问转运商客服再传");
  expect(html.match(/>看信</g)).toHaveLength(2);
  expect(html.match(/>办好了</g)).toHaveLength(2);
  // 不放链接，也不给去上传的按钮
  expect(html).not.toMatch(/<a\b|href=|去上传/);
  expect(html).not.toContain("DEMO 停更的");
});

it("轨迹写着在等证件的不是信：只有「打开运单」；全是这种的，那句话不提信", () => {
  const wait: TodoItem = { kind: "needs", title: "上传清关资料或身份信息", detail: "ECMS · 运单 JD9000000961 · 从 2026-12-18 开始等", thumb: null, orderId: "o1", packageId: "p1" };
  const both = panel(board([row(1), wait]));
  expect(both.match(/>打开运单</g)).toHaveLength(1);
  expect(both.match(/>办好了</g)).toHaveLength(1);
  expect(both).toContain(`${NEEDS_SAFETY}。`);
  const only = panel(board([wait]));
  expect(only).toContain("从 2026-12-18 开始等");
  expect(only).toContain("从快递官网或 App 进去办。");
  expect(only).not.toMatch(/看信|办好了|信里的链接/);
});

it("没有要办的，照旧先看别的，那句话也不出现", () => {
  const html = panel(board([]));
  expect(html).toContain("DEMO 停更的");
  expect(html).not.toContain(NEEDS_SAFETY);
});

it("首页：「今天要处理」在「数据整理」前面", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: none });
  const client = new QueryClient();
  client.setQueryData(TIDY_KEY, { items: [{ kind: "price", total: 3 }], missed: [] });
  const html = show(createElement(HomeToday, { apiOnline: true, tasks: [], notify: none, onOpenView: none, onOpenShipment: none, onOpenReview: none, onOpenUncategorized: none, onOrdersChanged: none, onTasksChanged: none }), client);
  vi.unstubAllGlobals();
  const [todo, tidy] = [html.indexOf('id="home-todo"'), html.indexOf('id="tidy-title"')];
  expect(todo).toBeGreaterThan(0);
  expect(tidy).toBeGreaterThan(todo);
});

it("点了「办好了」，提示条里有「撤销」，留 10 秒", () => {
  const [action, extra] = undoToast(none);
  expect(extra.durationMs).toBe(10_000);
  const html = show(createElement(Toast, { message: { id: 1, text: "收起来了", tone: "ok", action, ...extra }, onDismiss: none }));
  expect(html).toMatch(/收起来了.*10 秒内可撤销.*>撤销<\/button>/);
});

const item = (over: Partial<ApiReviewItem> = {}): ApiReviewItem => ({
  id: "r1", reason: "extract_fail", candidates: [], proposed: { notes: "请补充清关资料", source: "qq_mail" }, sourceRecordId: "s1", status: "open", resolution: null, resolvedBy: null, resolvedAt: null, createdAt: "2026-12-20T03:00:00Z",
  sourceMail: { subject: "请补充清关资料", source: "qq_mail" }, needs: { text: "上传清关资料或身份信息", warning: "发件人是 bad.example，先问转运商客服再传" }, ...over,
});

it("核实队列：旧信也写「要你办的」，有同一句提醒、看原文和办好了", () => {
  const html = show(createElement(ReviewQueue, { items: [item()], apiOnline: true, onChanged: none }));
  expect(html).toContain("要你办的");
  expect(html).not.toContain("没认出单号");
  expect(html).toContain("发件人是 bad.example，先问转运商客服再传");
  expect(html).toContain(NEEDS_SAFETY);
  expect(html).toContain(">看原文<");
  expect(html).toContain(">办好了<");
  const plain = show(createElement(ReviewQueue, { items: [item({ needs: null })], apiOnline: true, onChanged: none }));
  expect(plain).toContain("没认出单号");
  expect(plain).not.toContain(">办好了<");
});

it("核实队列按原因筛选，旧信归在「要你办的」", () => {
  const items = [item(), item({ id: "r2", needs: null })];
  expect(filterReviewCards(items, { reason: "needs_action" }).map((r) => r.item.id)).toEqual(["r1"]);
  expect(filterReviewCards(items, { reason: "extract_fail" }).map((r) => r.item.id)).toEqual(["r2"]);
});

it("看原文：要你办的信不显示网址，别的信照旧", () => {
  const client = new QueryClient();
  client.setQueryData(boardKeys.sourceRecord("s1"), { ok: true, source: { id: "s1", source: "qq_mail", externalId: "x@example.com", receivedAt: "2026-12-20T03:00:00Z", subject: "请补充清关资料", storageUri: null, rawText: "请点这里上传：https://bad.example/up?id=1，或打开 www.bad.example/a。谢谢", classification: "action_required", processStatus: "processed" } });
  const open = (review: ApiReviewItem) => show(createElement(SourceOriginalPanel, { review, onClose: none }), client);
  const html = open(item());
  expect(html).toContain("请点这里上传：（网址），或打开 （网址）。谢谢");
  expect(html).not.toContain("bad.example/");
  expect(open(item({ needs: null }))).toContain("https://bad.example/up?id=1");
  expect(hideLinks("网址 HTTP://A.example/b。完")).toBe("网址 （网址）。完");
  expect(hideLinks("到 bad.example/up?id=1 上传，日期 12/24，1.5/2 公斤")).toBe("到 （网址） 上传，日期 12/24，1.5/2 公斤");
});
