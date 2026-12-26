/** v3.9 看原信、去邮箱找：组件的几种样子，和该有它的页面上都有。信、单号、地址全是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DuplicateOrder } from "../shared/contracts/duplicates.ts";
import type { ForwarderFee } from "../shared/contracts/forwarderFees.ts";
import type { MailRef } from "../shared/contracts/mailRef.ts";
import { MailLinks } from "../src/components/MailLinks.tsx";
import { OrderMails } from "../src/components/OrderMails.tsx";
import { RecentUpdates } from "../src/components/RecentUpdates.tsx";
import { MailCheckDrawer } from "../src/components/stock/MailCheck.tsx";
import { DuplicateDrawer } from "../src/components/tidy/DuplicateDrawer.tsx";
import { ForwarderFeeDrawer } from "../src/components/tidy/ForwarderFeeDrawer.tsx";
import { DUPLICATES_KEY } from "../src/lib/duplicatesApi.ts";
import { FORWARDER_FEES_KEY } from "../src/lib/forwarderFeesApi.ts";
import { leadMail, mailRefsKey, newerMail } from "../src/lib/mailRefs.ts";
import { recentUpdateItem } from "../src/lib/recentUpdates.ts";
import { originalText } from "../src/lib/sourceOriginal.ts";
import { MAIL_CHECK_KEY } from "../src/lib/stockApi.ts";
import type { Shipment } from "../src/types.ts";

const mail = (id: string, v: Partial<MailRef> = {}): MailRef => ({ id, subject: `DEMO 发货通知 ${id}`, sender: '"DEMO Shop" <no-reply@shop.example>', at: "2026-12-20T02:00:00.000Z", hasText: true, boxes: ["qq"], messageId: `${id}@shop.example`, ...v });
const html = (el: ReactElement, client = new QueryClient()) => renderToString(createElement(QueryClientProvider, { client }, el)).replaceAll("<!-- -->", "");
const links = (m: MailRef | undefined) => html(createElement(MailLinks, { mail: m }));

describe("组件", () => {
  it("QQ：看原信 + 复制标题再去首页；网址里没有标题，也没有登录凭证", () => {
    const out = links(mail("a"));
    expect(out).toContain(">看原信<");
    expect(out).toContain("复制标题，去 QQ 邮箱找");
    expect(out).toContain('href="https://mail.qq.com/"');
    expect(out).toContain('rel="noreferrer noopener"');
  });

  it("Gmail 直接到那一封，不用复制", () => {
    const out = links(mail("a", { boxes: ["gmail"] }));
    expect(out).toContain("在 Gmail 打开");
    expect(out).toContain("rfc822msgid:a%40shop.example");
    expect(out).not.toContain("复制标题");
  });

  it("没存原文的写明，只能去邮箱找", () => {
    const out = links(mail("a", { hasText: false }));
    expect(out).toContain("这封信没存原文");
    expect(out).not.toContain("看原信");
    expect(out).toContain("去 QQ 邮箱找");
  });

  it("分不出哪个邮箱的，点了再挑；没有网页版的只能看原信；没有信什么都不显示", () => {
    const several = links(mail("a", { boxes: ["qq", "gmail"] }));
    expect(several).toContain(">去邮箱找<");
    expect(several).not.toContain("href=");
    const none = links(mail("a", { boxes: [] }));
    expect(none).toContain(">看原信<");
    expect(none).not.toMatch(/邮箱找|href=/);
    expect(links(undefined)).toBe("");
  });

  it("一张单几封信：先给建单的那封，其余收着；没有信连标题也不出现", () => {
    const list = [mail("新"), mail("建", { made: true }), mail("旧")];
    const wrap = (inner: unknown) => createElement("section", null, "来信", inner as ReactElement);
    const out = html(createElement(OrderMails, { mails: list, wrap }));
    expect(out).toContain("DEMO 发货通知 建");
    expect(out).toContain("这一单是它建的 · 2026-12-20 10:00 · no-reply@shop.example");
    expect(out).not.toContain("DEMO 发货通知 新");
    expect(out).toContain("另外 2 封");
    expect(html(createElement(OrderMails, { mails: [], wrap }))).toBe("");
    expect(leadMail([mail("新"), mail("旧")])!.id).toBe("旧");
    // 只写着单号的排在归给这一单的后面，标明是怎么找出来的
    const named = mail("写着", { named: true });
    expect(leadMail([mail("新"), named])!.id).toBe("新");
    expect(html(createElement(OrderMails, { mails: [named], wrap }))).toContain("信里写着这个单号 · 2026-12-20 10:00");
  });
});

it("原信的正文：没有能点的东西，假链接写出真去处", () => {
  const out = originalText('<p>DEMO <a href="https://evil.example/x">查看</a></p><script>alert(1)</script>\nhttps://www.shop.example/a [https://evil.example/login?k=1]');
  expect(out).not.toMatch(/<|https?:|alert|k=1/);
  expect(out).toContain("DEMO 查看 （链接：evil.example）");
  expect(out).toContain("（链接：evil.example，和文字写的 www.shop.example 不一样）");
  // 存成网页的信，去掉标签以后还看得出真去处
  expect(originalText('<p>打开 <a class="b" href=\'https://evil.example/up?k=1\'><b>www.shop.example</b>\n</a>上传</p>')).toBe("打开 www.shop.example （链接：evil.example，和文字写的 www.shop.example 不一样） 上传");
  expect(originalText('<div><a name="top">DEMO</a> <a href="mailto:a@shop.example">写信</a> <a href="https://shop.example/x">没写完</div>')).toBe("DEMO 写信 没写完");
  // 收信时转成文字的：按记下的域名分清图片和链接
  const sent = "https://www.shop.example/a [https://evil.example/r?k=1][https://img.example/open?u=2]";
  expect(originalText(sent, "evil.example")).toBe("（链接：evil.example，和文字写的 www.shop.example 不一样）");
  expect(originalText(sent, null)).not.toContain("不一样");
  expect(originalText(null)).toBe("这封信没存原文。");
  expect(originalText("body { a:b } ".repeat(14))).toContain("读不出正文");
});

describe("该有的页面都有", () => {
  const client = (key: readonly unknown[], data: unknown, ids: Parameters<typeof mailRefsKey>[0]) => {
    const c = new QueryClient();
    c.setQueryData(key, data);
    c.setQueryData(mailRefsKey(ids), { mails: { m1: mail("m1") }, orders: { o1: [mail("m1", { made: true })] } });
    return c;
  };
  const noop = () => {};

  it("转运商邮件里的费用", () => {
    const fee: ForwarderFee = { mailId: "m1", day: "2026-12-20", kind: "shipped", forwarder: "DEMO", subject: "DEMO", trackingNos: [], weightText: null, amount: "72", currency: "HKD", orderIds: [], packageIds: ["p"], name: "DEMO 台灯", reason: null, note: null };
    expect(html(createElement(ForwarderFeeDrawer, { onClose: noop, onDone: noop }), client(FORWARDER_FEES_KEY, [fee], { mails: ["m1"] }))).toContain("看原信：DEMO 发货通知 m1");
  });

  it("按邮件核对", () => {
    const fix = { orderId: "o1", orderNo: "250-9800001-1000001", platform: "Amazon.co.jp", name: "DEMO 台灯", lines: [{ itemId: "i", name: "DEMO 台灯", from: 1, to: 2, unitPrice: null }], amount: null };
    expect(html(createElement(MailCheckDrawer, { onClose: noop, onDone: noop }), client(MAIL_CHECK_KEY, [fix], { orders: ["o1"] }))).toContain("看原信：DEMO 发货通知 m1");
  });

  it("重复的订单：邮件建的那张才有", () => {
    const order = (id: string, source: DuplicateOrder["source"]): DuplicateOrder => ({ id, orderNo: "250-9800001-1000001", platform: "Amazon.co.jp", status: "已下单", name: "DEMO 台灯", quantity: 1, amount: null, currency: null, packages: 0, trackingNos: [], createdDay: "2026-12-20", source, traded: 0, recommended: id === "o1", separate: false });
    const out = html(createElement(DuplicateDrawer, { onClose: noop, onDone: noop }), client(DUPLICATES_KEY, [{ key: "k", orderNo: "250-9800001-1000001", orders: [order("o1", "mail"), order("o2", "manual")] }], { orders: ["o1"] }));
    expect(out.split(">看原信<").length - 1).toBe(1);
  });

  it("最近更新：信比最后一条轨迹新才算是信里来的", () => {
    const ship = (eventAt: string) => ({ id: "s", name: "DEMO 台灯", platform: "Amazon.co.jp", latest: "已发货", status: "运输中", tone: "default", eventAt, serverOrderId: "o1", steps: [], events: [] }) as unknown as Shipment;
    const show = (eventAt: string) => html(createElement(RecentUpdates, { items: [recentUpdateItem(ship(eventAt), Date.parse("2026-12-20T05:00:00Z"))], apiOnline: true }), client(["-"], 0, { orders: ["o1"] }));
    expect(show("")).toContain("看原信");
    expect(show("2026-12-20T01:00:00Z")).toContain("看原信");
    expect(show("2026-12-20T03:00:00Z")).not.toContain("看原信");
    expect(newerMail([], "")).toBeUndefined();
  });
});
