/** 「要你办的」在页面上：首页一组、核实队列里的提示、看原文不带网址。数据全是编的。 */
import { readdirSync, readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardToday, TodoItem } from "../shared/contracts/stock.ts";
import type { MailRef } from "../shared/contracts/mailRef.ts";
import { hideLinks, hideSites, NEEDS_SAFETY } from "../shared/domain/needsAction.ts";
import { ReviewQueue } from "../src/components/ReviewQueue.tsx";
import { MailLinks } from "../src/components/MailLinks.tsx";
import { OrderMails } from "../src/components/OrderMails.tsx";
import { SourceOriginalPanel } from "../src/components/SourceOriginalPanel.tsx";
import { TodoPanel } from "../src/components/stock/TodoPanel.tsx";
import { mailRefsKey } from "../src/lib/mailRefs.ts";
import type { ApiReviewItem } from "../src/lib/reviewApi.ts";
import { buildReviewCard, filterReviewCards } from "../src/lib/reviewCard.ts";
import { boardKeys } from "../src/queries/boardData.ts";

// 弹窗画在 body 上，这里没有浏览器，就地画出来看
vi.mock("react-dom", async (load) => ({ ...(await load<object>()), createPortal: (el: unknown) => el }));
beforeAll(() => void vi.stubGlobal("document", { body: {} }));
afterAll(() => vi.unstubAllGlobals());

const show = (el: ReactElement, client = new QueryClient()) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, el));
const row = (n: number, warning: string | null = null): TodoItem => ({
  kind: "needs", title: "上传清关资料或身份信息", detail: `MyUS · 转运单 ZY900000100${n} · 最近一封 2026-12-20 · 来过 2 封`, thumb: null, mail: { reviewIds: [`r${n}`, `q${n}`], mailId: `s${n}`, warning },
});
const board = (needs: TodoItem[]): BoardToday => ({
  ok: true, day: "2026-12-21", todoTotal: needs.length + 1, oldUnsorted: 0, summary: null,
  todos: [{ kind: "needs", total: needs.length, items: needs }, { kind: "stale", total: 1, items: [{ kind: "stale", title: "DEMO 停更的", detail: "停更 5 天", thumb: null, packageId: "p", orderId: "o" }] }],
});
const none = () => {};
/** 信里的网址；自己邮箱的首页不算 */
const URL_RE = /https?:(?!\/\/mail\.qq\.com\/")|bad\.example\/|www\.bad|get-form/;
const letter = (id: string, v: Partial<MailRef> = {}): MailRef => ({ id, subject: "请补充清关资料", sender: "MyUS <service@bad.example>", at: "2026-12-20T03:00:00.000Z", hasText: true, boxes: ["qq"], messageId: null, ...v });
const refs = (client: QueryClient, ...ids: string[]) => (client.setQueryData(mailRefsKey({ mails: ids }), { mails: Object.fromEntries(ids.map((id) => [id, letter(id)])), orders: {} }), client);
const panel = (d: BoardToday) => show(createElement(TodoPanel, { today: d, trade: { act: async () => true } as never, onOpenShipment: none, goStock: none, goSales: none }), refs(new QueryClient(), "s1", "s2"));

it("首页：有要办的就先看到它，一行一个编号，固定写一句从哪里进去办", () => {
  const html = panel(board([row(1, "发件人是 customs-upload.example，先问转运商客服再传"), row(2)]));
  expect(html).toContain('aria-pressed="true">要你办的<small>2</small>');
  expect(html).toContain(`${NEEDS_SAFETY}。`);
  expect(html).toContain("转运单 ZY9000001001 · 最近一封 2026-12-20 · 来过 2 封");
  expect(html).toContain("发件人是 customs-upload.example，先问转运商客服再传");
  expect(html.match(/>看原信</g)).toHaveLength(2);
  expect(html.match(/>办好了</g)).toHaveLength(2);
  // 不放信里的链接，也不给去上传的按钮：唯一能点出去的是自己邮箱的首页
  expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(["https://mail.qq.com/", "https://mail.qq.com/"]);
  expect(html).not.toContain("去上传");
  expect(html).not.toContain("DEMO 停更的");
});

it("没有要办的，照旧先看别的，那句话也不出现", () => {
  const html = panel(board([]));
  expect(html).toContain("DEMO 停更的");
  expect(html).not.toContain(NEEDS_SAFETY);
});

const item = (over: Partial<ApiReviewItem> = {}): ApiReviewItem => ({
  id: "r1", reason: "extract_fail", candidates: [], proposed: { notes: "请补充清关资料", source: "qq_mail" }, sourceRecordId: "s1", status: "open", resolution: null, resolvedBy: null, resolvedAt: null, createdAt: "2026-12-20T03:00:00Z",
  sourceMail: { subject: "请补充清关资料", source: "qq_mail" }, needs: { text: "上传清关资料或身份信息", warning: "发件人是 bad.example，先问转运商客服再传" }, ...over,
});

it("核实队列：旧信也写「要你办的」，有同一句提醒、看原文和办好了", () => {
  const html = show(createElement(ReviewQueue, { items: [item()], apiOnline: true, onChanged: none }), refs(new QueryClient(), "s1"));
  expect(html).toContain("要你办的");
  expect(html).not.toContain("没认出单号");
  expect(html).toContain("发件人是 bad.example，先问转运商客服再传");
  expect(html).toContain(NEEDS_SAFETY);
  expect(html.match(/>看原信</g)).toHaveLength(1);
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

describe("要你办的信，从哪儿打开都看不到网址", () => {
  const BODY = '请点<a href="https://bad.example/up?id=1">这里</a>上传 [https://bad.example/up?id=1]，或打开 www.bad.example/a，或登录 get-form.example 填写。附件 form.pdf，有事写信到 help@bad.example。谢谢';
  const stored = (needs: boolean, subject = "请补充清关资料 https://bad.example/t") => ({ ok: true, source: { id: "s1", source: "qq_mail", externalId: "x@example.com", receivedAt: "2026-12-20T03:00:00Z", subject, sender: '"www.bad.example/x" <service@bad.example>', linkHosts: "bad.example cdn.bad.example", storageUri: null, rawText: BODY, classification: "action_required", processStatus: "processed", needs } });
  const open = (props: { mail?: MailRef; review?: ApiReviewItem }, data?: object) => {
    const client = new QueryClient();
    if (data) client.setQueryData(boardKeys.sourceRecord("s1"), data);
    return show(createElement(SourceOriginalPanel, { ...props, onClose: none }), client);
  };
  const plainItem = item({ needs: null });

  it.each([
    ["首页、订单、最近更新、转运费这些只有信的", { mail: letter("s1") }],
    ["核实队列、待办，核实项还开着的", { review: item() }],
    ["核实项已经收起来的", { review: plainItem }],
  ])("%s", (_, props) => {
    const html = open(props, stored(true));
    expect(html).not.toMatch(URL_RE);
    expect(html).not.toMatch(/<a [^>]*href="(?!https:\/\/mail\.qq\.com\/")/);
    expect(html).not.toContain("链接通向");
    expect(html).toContain("（网址）");
    expect(html).toContain(NEEDS_SAFETY);
    // 认真假要用的照样写全
    expect(html).toContain("<b>service@bad.example</b>");
    expect(html).toContain("附件 form.pdf，有事写信到 help@bad.example");
  });

  it("还没取到原文、没取到的，先按要藏的来", () => {
    const mail = letter("s1", { subject: "请上传 https://bad.example/up" });
    const notes = { needs: null, sourceMail: null, proposed: { notes: "到 https://bad.example/up 上传", source: "qq_mail" } };
    for (const html of [open({ mail }), open({ mail }, { ok: false, message: "来源记录不存在" }), open({ review: item(notes) }, { ok: false })]) {
      expect(html).toContain("（网址）");
      expect(html.replaceAll("service@bad.example", "")).not.toContain("bad.example");
    }
  });

  it("从 Notion 带来的外链也不给", () => {
    const pageId = "0123456789abcdef0123456789abcdef";
    const review = item({ proposed: { pageId, source: "qq_mail" } });
    expect(open({ review }, stored(true))).not.toContain("notion.so");
    expect(open({ review: { ...review, needs: null } }, stored(false))).toContain("notion.so");
  });

  it("别的信：写真实域名，不能点", () => {
    const html = open({ mail: letter("s1") }, stored(false));
    expect(html).toContain("（链接：bad.example）");
    expect(html).toContain("链接通向");
    expect(html).not.toMatch(/https?:\/\/bad|up\?id/);
    expect(html).not.toContain(NEEDS_SAFETY);
  });

  it("没打开以前，列表里的标题也不带网址", () => {
    const subject = "请上传 https://bad.example/up";
    expect(buildReviewCard(item({ sourceMail: { subject, source: "qq_mail" } })).title).toBe("请上传 （网址）");
    expect(show(createElement(OrderMails, { mails: [letter("s1", { subject })] }))).not.toMatch(URL_RE);
    // 整个标题就是网址的，没什么可复制的
    expect(show(createElement(MailLinks, { mail: letter("s1", { subject: "https://bad.example/up" }) }))).not.toMatch(/复制标题|bad\.example/);
  });

  it("读得到原文的页面只有这一个弹窗", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${dir}/${f.name}`) : [`${dir}/${f.name}`]));
    expect(files("src").filter((f) => f.endsWith(".tsx") && /fetchSourceRecord|\/api\/mail\/sources/.test(readFileSync(f, "utf8")))).toEqual(["src/components/SourceOriginalPanel.tsx"]);
  });
});

it("网址、网站名换成（网址），日期、小数、文件名、邮箱地址不动", () => {
  expect(hideLinks("网址 HTTP://A.example/b。完")).toBe("网址 （网址）。完");
  expect(hideLinks("到 bad.example/up?id=1 上传，日期 12/24，1.5/2 公斤")).toBe("到 （网址） 上传，日期 12/24，1.5/2 公斤");
  expect(hideSites("登录 upload.bad.example，重 1.5 公斤，附件 a.pdf，写信 a.b@bad.example，Co.Ltd")).toBe("登录 （网址），重 1.5 公斤，附件 a.pdf，写信 a.b@bad.example，Co.Ltd");
});
