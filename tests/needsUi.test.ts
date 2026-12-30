/** 「要你办的」在页面上：首页一组、核实队列里的提示、看原文不带网址。数据全是编的。 */
import { readdirSync, readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardToday, TodoItem } from "../shared/contracts/stock.ts";
import type { MailRef } from "../shared/contracts/mailRef.ts";
import { MISMATCH_NOTE } from "../shared/domain/mailLinks.ts";
import { hideLinks, NEEDS_BY_TRACK, NEEDS_SAFETY } from "../shared/domain/needsAction.ts";
import { HomeToday } from "../src/components/HomeToday.tsx";
import { ReviewQueue } from "../src/components/ReviewQueue.tsx";
import { MailLinks } from "../src/components/MailLinks.tsx";
import { OrderMails } from "../src/components/OrderMails.tsx";
import { SourceOriginalPanel } from "../src/components/SourceOriginalPanel.tsx";
import { TodoPanel } from "../src/components/stock/TodoPanel.tsx";
import { Toast, undoToast } from "../src/components/Toast.tsx";
import { mailRefsKey } from "../src/lib/mailRefs.ts";
import type { ApiReviewItem } from "../src/lib/reviewApi.ts";
import { buildReviewCard, filterReviewCards } from "../src/lib/reviewCard.ts";
import { TIDY_KEY } from "../src/lib/tidyApi.ts";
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
const URL_RE = /https?:(?!\/\/mail\.qq\.com\/")|bad\.example\//;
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

it("轨迹写着在等收件人办的不是信：只有「打开运单」；全是这种的，那句话不提信", () => {
  const wait: TodoItem = { kind: "needs", title: "上传清关资料或身份信息", detail: "ECMS · 运单 JD9000000961 · 从 2026-12-18 开始等", thumb: null, orderId: "o1", packageId: "p1" };
  const both = panel(board([row(1), wait]));
  expect(both.match(/>打开运单</g)).toHaveLength(1);
  expect(both.match(/>办好了</g)).toHaveLength(1);
  expect(both).toContain(`${NEEDS_SAFETY}。没有「办好了」的，办好以后等快递更新。`);
  const only = panel(board([wait]));
  expect(only).toContain("从 2026-12-18 开始等");
  expect(only).toContain(`${NEEDS_BY_TRACK}。`);
  expect(only).not.toMatch(/看信|办好了|信里的链接/);
});

it("信要证件、轨迹催税的那一行：两个按钮都有，打开的是催税的那个包裹", () => {
  const mixed: TodoItem = { ...row(1), title: "上传清关资料或身份信息、补缴税费", orderId: "o1", packageId: "p1", mail: { ...row(1).mail!, left: "补缴税费" } };
  const html = panel(board([mixed, row(2)]));
  expect(html.match(/>打开运单</g)).toHaveLength(1);
  expect(html.match(/>办好了</g)).toHaveLength(2);
  expect(html).toContain('aria-label="打开运单：上传清关资料或身份信息、补缴税费');
  // 都有「办好了」，不用再说「没有办好了的」
  expect(html).toContain(`${NEEDS_SAFETY}。</p>`);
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
  const html = show(createElement(HomeToday, { apiOnline: true, tasks: [], shipments: [], receive: {}, notify: none, onOpenView: none, onOpenShipment: none, onOpenUncategorized: none, onOrdersChanged: none, onTasksChanged: none }), client);
  vi.stubGlobal("localStorage", undefined);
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

it("核实队列：可能是哪一单，单号点得开；没给打开的办法就只写出来", () => {
  const items = [item({ needs: null, reason: "untrusted_sender", choices: [{ orderId: "o1", name: "DEMO-9001", status: "运输中", day: "2026-12-20", goods: ["DEMO 保温杯 ×1"] }] })];
  const draw = (more: object) => show(createElement(ReviewQueue, { items, apiOnline: true, onChanged: none, ...more }));
  expect(draw({ onOpenOrder: none })).toMatch(/可能是 <button[^>]*>DEMO-9001<\/button>/);
  expect(draw({})).toMatch(/可能是 <span>DEMO-9001<\/span>/);
});

describe("核实队列：看板里后来有了这一单", () => {
  const NO = "250-9620001-1000001";
  const here = (name: string, more: Partial<ApiReviewItem> = {}) => show(createElement(ReviewQueue, {
    items: [item({ needs: null, reason: "unknown_site", proposed: { platform: "亚马逊", orderNo: NO, trackingNo: "JD9620000000001", extract: { merchant: "amazon_unknown" } }, choices: name ? [{ orderId: "o1", name, status: "待发货", day: "2026-12-20", goods: ["DEMO 保温杯 ×1"] }] : [], ...more })],
    apiOnline: true, onChanged: none, onOpenOrder: none,
  }));
  /** 「关联与拆分」外面的：一眼看到的 */
  const outside = (html: string) => html.replace(/<details.*?<\/details>/gs, "");
  const button = (html: string, text: string) => html.match(new RegExp(`<button[^>]*>${text}`))?.[0] ?? "";

  it("还没有：先选站点才能新建", () => {
    const html = here("");
    expect(html).toContain("看板里还没有这一单，可以新建，也可以填订单号关联");
    expect(outside(html)).toContain("建单前请选");
    expect(button(html, "确认采用该值")).toContain("disabled");
  });
  it("有了：写是哪一单，直接并进去，不拦着选站点；真要另建的，在「关联与拆分」里选", () => {
    const html = here(NO);
    expect(html).not.toContain("看板里还没有这一单");
    expect(html).toMatch(new RegExp(`可能是 <button[^>]*>${NO}</button>`));
    expect(outside(html)).not.toContain("建单前请选");
    expect(html).toContain("建单前请选");
    expect(button(html, "并进这一单")).toMatch(/^(?!.*disabled).*btn-primary/);
    expect(button(html, "拆分新建")).toContain("disabled");
    expect(html).toContain("并进去不会再建一单");
  });
  it("只有拆开记的「号-2」：问是不是这一单，不拿确认去再建一单", () => {
    const html = here(`${NO}-2`, { reason: "untrusted_sender", proposed: { platform: "Amazon.co.jp", orderNo: NO } });
    expect(html).toContain("这个订单是拆开记的，信里说的是哪一单？");
    expect(button(html, "是这一单")).not.toBe("");
    expect(button(html, "确认采用该值")).toBe("");
  });
});

it("核实队列按原因筛选，旧信归在「要你办的」", () => {
  const items = [item(), item({ id: "r2", needs: null })];
  expect(filterReviewCards(items, { reason: "needs_action" }).map((r) => r.item.id)).toEqual(["r1"]);
  expect(filterReviewCards(items, { reason: "extract_fail" }).map((r) => r.item.id)).toEqual(["r2"]);
});

describe("打开原信", () => {
  const BODY = '请点<a href="https://bad.example/up?id=1">这里</a>上传 [https://bad.example/up?id=1]，或打开 www.myus.example [https://bad.example/up?id=2]。谢谢';
  const stored = (needs: boolean, sender: string | null = '"MyUS 客服" <service@bad.example>') => ({ ok: true, source: { id: "s1", source: "qq_mail", externalId: "x@example.com", receivedAt: "2026-12-20T03:00:00Z", subject: "请补充清关资料 https://bad.example/t?k=1", sender, linkHosts: "bad.example cdn.bad.example", storageUri: null, rawText: BODY, classification: "action_required", processStatus: "processed", needs } });
  const open = (props: { mail?: MailRef; review?: ApiReviewItem }, data?: object) => {
    const client = new QueryClient();
    if (data) client.setQueryData(boardKeys.sourceRecord("s1"), data);
    return show(createElement(SourceOriginalPanel, { ...props, onClose: none }), client);
  };

  it.each([
    ["首页、订单、最近更新、转运费这些只有信的", { mail: letter("s1") }],
    ["核实队列、待办，核实项还开着的", { review: item() }],
    ["核实项已经收起来的", { review: item({ needs: null }) }],
  ])("要你办的信，从哪儿打开都写提醒和发件邮箱的域名：%s", (_, props) => {
    const html = open(props, stored(true));
    expect(html).toContain(`${NEEDS_SAFETY}。这封信是用 bad.example 的邮箱发来的。`);
    expect(html).toContain("<b>service@bad.example</b>");
    // 网址只写通向哪个网站，不能点；能点出去的只有自己邮箱的首页
    expect(html).not.toMatch(URL_RE);
    expect([...html.matchAll(/href="([^"]*)"/g)].every((m) => m[1] === "https://mail.qq.com/")).toBe(true);
    expect(html).toContain("请补充清关资料 （链接：bad.example）");
    expect(html).toContain("上传 （链接：bad.example），或打开 www.myus.example （链接：bad.example，和文字写的 www.myus.example 不一样）");
    expect(html).toContain(MISMATCH_NOTE);
  });

  it("没记下发件人的写明；别的信不写提醒，网址一样只写网站", () => {
    expect(open({ mail: letter("s1", { sender: null }) }, stored(true, null))).toContain(`${NEEDS_SAFETY}。这封信没记下发件人。`);
    const html = open({ mail: letter("s1") }, stored(false));
    expect(html).not.toContain(NEEDS_SAFETY);
    expect(html).not.toMatch(URL_RE);
    expect(html).toContain("（链接：bad.example）");
    // 没有标「不一样」的，不写那句说明
    const plain = stored(false);
    expect(open({ mail: letter("s1") }, { ...plain, source: { ...plain.source, rawText: "DEMO 点这里 [https://bad.example/up]" } })).not.toContain(MISMATCH_NOTE);
  });

  it("原文没取到，手上有的标题、备注也不带网址", () => {
    const notes = { needs: null, sourceMail: null, proposed: { notes: "到 https://bad.example/up 上传", source: "qq_mail" } };
    for (const html of [open({ mail: letter("s1", { subject: "请上传 https://bad.example/up" }) }), open({ review: item(notes) }, { ok: false })]) {
      expect(html).toContain("（链接：bad.example）");
      expect(html).not.toMatch(URL_RE);
    }
  });

  it("读得到原文的页面只有这一个弹窗", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${dir}/${f.name}`) : [`${dir}/${f.name}`]));
    expect(files("src").filter((f) => f.endsWith(".tsx") && /fetchSourceRecord|\/api\/mail\/sources/.test(readFileSync(f, "utf8")))).toEqual(["src/components/SourceOriginalPanel.tsx"]);
  });
});

it("首页、列表里的标题不带网址，没写 http 的也去；日期、小数不动", () => {
  expect(hideLinks("请上传包裹清关资料 https://bad.example/x bad.example/y")).toBe("请上传包裹清关资料 （网址） （网址）");
  expect(hideLinks("网址 HTTP://A.example/b。完")).toBe("网址 （网址）。完");
  expect(hideLinks("到 bad.example/up?id=1 上传，日期 12/24，1.5/2 公斤")).toBe("到 （网址） 上传，日期 12/24，1.5/2 公斤");
  const subject = "请上传 https://bad.example/up";
  expect(buildReviewCard(item({ sourceMail: { subject, source: "qq_mail" } })).title).toBe("请上传 （网址）");
  expect(show(createElement(OrderMails, { mails: [letter("s1", { subject })] }))).not.toMatch(URL_RE);
  // 整个标题就是网址的，没什么可复制的
  expect(show(createElement(MailLinks, { mail: letter("s1", { subject: "https://bad.example/up" }) }))).not.toMatch(/复制标题|bad\.example/);
});
