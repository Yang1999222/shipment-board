/** v3.15.0 「收到的邮件」页面：每封怎么写、哪些能点、跟买货无关的收成一行、没拉过的日子、选订单、设置里取消。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { MailCoverage, MailInbox as Inbox, MailInboxQuery, MailRow, MailSenderRule } from "../shared/contracts/mailInbox.ts";
import { MailInbox } from "../src/components/MailInbox.tsx";
import { MailSenders } from "../src/components/MailSenders.tsx";
import { MailGaps } from "../src/components/mail/MailGaps.tsx";
import { MailItem, MailNote } from "../src/components/mail/MailItem.tsx";
import { MailMovedLeft } from "../src/components/mail/MailMoveDrawer.tsx";
import { MailTools } from "../src/components/mail/MailTools.tsx";
import { mailActions } from "../src/lib/mailActions.ts";
import { MAIL_COVERAGE_KEY, MAIL_SENDERS_KEY, mailInboxKey } from "../src/lib/mailInboxApi.ts";
import { presetMail, takeMail, type MailTarget } from "../src/lib/mailNav.ts";

const nop = () => {};
const act = mailActions({ notify: nop, working: nop, changed: async () => {}, offer: nop, pick: nop, openOrder: nop, openReview: nop });
const row = (id: string, over: Partial<MailRow> = {}, subject = `DEMO 信 ${id}`): MailRow => ({
  ref: { id, subject, sender: "DEMO Shop <no-reply@shop.example>", at: "2026-12-28T01:30:00Z", hasText: true, boxes: ["gmail"], messageId: null },
  state: "known", why: "按订单号认的", orders: [], reviewId: null, mark: null, note: "", mailbox: "ab***@mail.example", cleared: false, moved: false,
  can: { useful: false, move: false }, address: "no-reply@shop.example", rule: null, ...over,
});
const item = (mail: MailRow) => renderToStaticMarkup(h(MailItem, { mail, picked: false, busy: false, act, onPick: nop, onMove: nop, onOpenOrder: nop, onOpenReview: nop }));
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));

describe("一封信", () => {
  it("写明标题、发件人、时间、哪个邮箱、认没认出来和原因、归到哪几单；删掉的单不能点", () => {
    const html = item(row("m1", { orders: [{ id: "o1", name: "DEMO 杯", no: "250-0000001-0000001" }, { id: "o2", name: "那一单已经删了", no: null, gone: true }] }));
    const text = html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
    for (const s of ["DEMO 信 m1", "2026-12-28 09:30", "DEMO Shop · no-reply@shop.example · ab***@mail.example", "已识别", "按订单号认的"]) expect(text).toContain(s);
    expect(buttons(html)).toContain("DEMO 杯 · 250-0000001-0000001");
    expect(html).toContain("那一单已经删了");
    expect(buttons(html).join()).not.toContain("那一单已经删了");
  });

  it("哪些能点看它是什么信", () => {
    const review = buttons(item(row("a", { state: "review", reviewId: "r1" })));
    expect(review).toContain("去核实");
    expect(review.join()).not.toMatch(/这封有用|认错了/);
    expect(buttons(item(row("b", { state: "other", can: { useful: true, move: false } })))).toContain("这封有用");
    expect(buttons(item(row("c", { state: "failed", can: { useful: true, move: false } })))).toContain("再读一次");
    const known = row("d", { can: { useful: false, move: true }, orders: [{ id: "o1", name: "DEMO 杯", no: null }] });
    expect(buttons(item(known))).toContain("认错了");
    // 只是提到看板里已有的单，没有归过：不说「归到」，也没有「认错了」
    const text = (m: MailRow) => item(m).replace(/<[^>]+>/g, "");
    expect(text(known)).toContain("归到DEMO 杯");
    const about = { ...known, can: { useful: true, move: false } };
    expect(text(about)).toContain("提到DEMO 杯");
    expect(buttons(item(about)).join()).not.toMatch(/认错了|选是哪一单/);
    // 办好了、但没归到哪一单的，说不上「认错」
    expect(buttons(item({ ...known, orders: [] }))).toContain("选是哪一单");
  });

  it("标记亮着哪个、备注写着什么看得见；清掉标题的照实写", () => {
    const html = item(row("m1", { mark: "todo", note: "问转运商要照片" }));
    expect(html).toMatch(/aria-pressed="true"[^>]*>要处理</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>没用</);
    expect(html).toContain("备注：问转运商要照片");
    expect(buttons(html)).toContain("改备注");
    expect(item(row("m2", { cleared: true }, ""))).toContain("标题和发件人满 90 天，清掉了");
  });

  it("每个按钮的读屏名字都带上是哪封信", () => {
    const html = item(row("m1", { reviewId: "r1", can: { useful: true, move: true } }));
    const plain = [...html.matchAll(/<button(?![^>]*title="打开这一单")[^>]*>/g)].map((m) => m[0]).filter((b) => !/aria-label="[^"]*DEMO 信 m1"/.test(b));
    expect(plain).toEqual([]);
  });

  it("好几封写同一句备注：写明是几封，没填不能存", () => {
    const html = renderToStaticMarkup(h(MailNote, { mails: [row("a", { note: "旧的" }), row("b")], act, onClose: nop }));
    expect(html).toContain("给这 2 封写同一句备注");
    expect(html).not.toContain("旧的");
    expect(html).toContain("其中 1 封写过备注，会换成这一句");
    expect(html).toMatch(/type="submit"[^>]*disabled/);
    const one = renderToStaticMarkup(h(MailNote, { mails: [row("a", { note: "旧的" })], act, onClose: nop }));
    expect(one).toContain('value="旧的"');
    expect(one).not.toContain("会换成这一句");
  });
});

describe("清单上面那一条", () => {
  const mails = Array.from({ length: 201 }, (_, i) => row(`m${i}`));
  const tools = (n: number, all = 2, children: ReactElement | null = null) => renderToStaticMarkup(h(MailTools, { mails: mails.slice(0, all), chosen: mails.slice(0, n), busy: false, act, onPick: nop, children }));

  it("没勾时只有「全选」；勾了就地换成按钮，写明几封", () => {
    expect(buttons(tools(0))).toEqual([]);
    expect(tools(0)).toContain("全选这 2 封");
    expect(tools(0)).not.toContain("data-on");
    const on = tools(1);
    expect(on).toContain("已选 1 封");
    expect(on).toContain('data-on="true"');
    expect(buttons(on)).toEqual(["要处理", "已处理", "没用", "去掉标记", "写备注", "取消选择"]);
    // 换了字，读屏念的还是「全选」
    expect(on).toContain('aria-label="全选这 2 封"');
  });

  it("超过一次能标的封数：不给标，说怎么办，能全放下", () => {
    const html = tools(201, 201);
    expect(html).toContain("一次最多标 200 封，去掉几封再点");
    expect(buttons(html)).toEqual(["取消选择"]);
  });

  it("没有信可勾也没有话要问：不画；有话要问的一直看得见", () => {
    expect(tools(0, 0)).toBe("");
    expect(tools(0, 0, h("p", null, "以后都这样？"))).toContain("以后都这样？");
    expect(tools(0, 2, h("p", null, "以后都这样？"))).toContain('data-on="true"');
  });
});

const none = { known: 0, review: 0, missed: 0, payment: 0, failed: 0, other: 0 };
const inbox = (mails: MailRow[], over: Partial<Inbox> = {}): Inbox => ({ ok: true, mails, next: null, counts: { ...none, known: mails.length }, marks: { todo: 0, done: 0, useless: 0 }, run: null, mailboxes: [{ id: "box1", label: "ab***@mail.example" }], ...over });
const box = (over: Partial<MailCoverage["mailboxes"][number]> = {}) => ({ id: "box1", label: "ab***@mail.example", gaps: [], unsure: [], ...over });

function wrap(el: ReactElement, seed: (qc: QueryClient) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  seed(qc);
  return renderToStaticMarkup(h(QueryClientProvider, { client: qc }, el));
}
const page = (ask: MailInboxQuery, data: Inbox | null, more: (qc: QueryClient) => void = nop) =>
  wrap(h(MailInbox, { apiOnline: true, orders: [], notify: nop, onOpenOrder: nop, onOpenReview: nop, onChanged: async () => {}, onSynced: async () => {}, onOpenSettings: nop }), (qc) => {
    if (data) qc.setQueryData(mailInboxKey(ask), { pages: [data], pageParams: [""] });
    more(qc);
  });
const ALL: MailInboxQuery = { q: "", limit: 50 };

describe("整页", () => {
  afterEach(() => void takeMail());

  it("状态带个数；「全部」不算跟买货无关的，那些收成一行，点开才列", () => {
    const html = page(ALL, inbox([row("m1"), row("m2", { state: "missed" })], { counts: { ...none, known: 1, missed: 1, other: 13 }, marks: { todo: 2, done: 0, useless: 5 } }));
    const seg = buttons(html);
    for (const s of ["全部2", "已识别1", "没认出来1", "等你核实0", "付款通知0", "没读成功0", "要处理2", "没用5"]) expect(seg).toContain(s);
    expect(seg).toContain("跟买货无关的 13 封点开看");
    expect(html).toMatch(/class="mail-other" aria-expanded="false"/);
    expect(html).toContain("全选这 2 封");
    expect(html.match(/class="mail-item"/g)).toHaveLength(2);
  });

  it("按标记筛：标过的里面跟买货无关的也列在一起，不另收一行", () => {
    presetMail({ mark: "useless" } as MailTarget);
    const html = page({ ...ALL, mark: "useless" }, inbox([row("m1", { state: "other", mark: "useless" })], { counts: { ...none, other: 9 }, marks: { todo: 0, done: 0, useless: 1 } }));
    expect(html).toContain("DEMO 信 m1");
    expect(html).not.toContain("跟买货无关的 9 封");
  });

  it("不是管理员：只说一句，不画空的筛选", () => {
    const html = page(ALL, null, (qc) => {
      qc.setDefaultOptions({ queries: { retryOnMount: false } });
      const q = qc.getQueryCache().build(qc, { queryKey: mailInboxKey(ALL) });
      q.setState({ ...q.state, status: "error", error: Object.assign(new Error("只有管理员能执行此操作"), { status: 403 }) });
    });
    expect(html).toBe('<p class="form-msg form-msg-error">收到的邮件只有管理员能看。</p>');
  });

  it("还有更早的才给「再看更早的」；只有一个邮箱不用挑", () => {
    const more = page(ALL, inbox([row("m1")], { next: "c2", mailboxes: [{ id: "a", label: "a***@mail.example" }, { id: "b", label: "b***@mail.example" }] }));
    expect(buttons(more)).toContain("再看更早的");
    expect(more).toContain("所有邮箱");
    const last = page(ALL, inbox([row("m1")]));
    expect(buttons(last)).not.toContain("再看更早的");
    expect(last).not.toContain("所有邮箱");
  });

  it("带着某一次拉的打开：写明是哪一次、几封，能看全部", () => {
    presetMail({ run: "r1" });
    const html = page({ ...ALL, run: "r1" }, inbox([row("m1")], { run: { id: "r1", at: "2026-12-29T01:30:00Z", total: 18 } }));
    expect(html).toContain("只看 2026-12-29 09:30 拉的这一次，一共 18 封");
    expect(buttons(html)).toContain("看全部的信");
    presetMail({ run: "gone" });
    expect(page({ ...ALL, run: "gone" }, inbox([]))).toContain("这一次没有拉到新的信");
  });

  it("带着某一封打开：只有这一封，不摆筛选；没有了照实说", () => {
    presetMail({ id: "m7" });
    const html = page({ id: "m7" }, inbox([row("m7", { state: "other" })]));
    expect(html).toContain("只看这一封");
    expect(html).toContain("DEMO 信 m7");
    expect(html).not.toContain("按标记看");
    presetMail({ id: "m8" });
    expect(page({ id: "m8" }, inbox([]))).toContain("没找到这封信，可能已经清掉了");
  });

  it("一封都没有：没接邮箱的给「去接邮箱」；只有无关的写明白", () => {
    expect(buttons(page(ALL, inbox([], { mailboxes: [] })))).toContain("去接邮箱");
    expect(page(ALL, inbox([]))).toContain("还没有收到信。");
    expect(page(ALL, inbox([], { counts: { ...none, other: 4 } }))).toContain("没有跟买货有关的信。");
    expect(page(ALL, null)).toContain("正在读收到的信…");
  });

  it("连不上服务端：说明白，不画空页", () => {
    const html = wrap(h(MailInbox, { apiOnline: false, orders: [], notify: nop, onOpenOrder: nop, onOpenReview: nop, onChanged: async () => {}, onSynced: async () => {}, onOpenSettings: nop }), nop);
    expect(html).toContain("服务端离线，收到的邮件要连上服务端才能看。");
  });

  it("没拉过的日子在筛选上面", () => {
    const html = page(ALL, inbox([row("m1")]), (qc) => qc.setQueryData(MAIL_COVERAGE_KEY, [box({ gaps: [{ from: "2026-12-20", to: "2026-12-22", days: 3 }] })]));
    expect(html.indexOf("没拉过的日子")).toBeGreaterThan(0);
    expect(html.indexOf("没拉过的日子")).toBeLessThan(html.indexOf("按认没认出来看"));
  });
});

describe("没拉过的日子", () => {
  const mail = { busy: false, pull: async () => {} };
  const gaps = (boxes: MailCoverage["mailboxes"], over = {}) => renderToStaticMarkup(h(MailGaps, { boxes, mail: { ...mail, ...over } }));

  it("按邮箱写日期段；全拉过只写一句", () => {
    const html = gaps([box({ gaps: [{ from: "2026-11-03", to: "2026-11-08", days: 6 }, { from: "2026-12-20", to: "2026-12-20", days: 1 }], unsure: [{ from: "2026-10-01", to: "2026-10-20", days: 20 }] }), { ...box(), id: "b", label: "b***@mail.example" }]);
    for (const s of ["ab***@mail.example", "12/20，1 天没拉过", "11/3 – 11/8，6 天没拉过", "10/1 – 10/20，20 天，不确定拉没拉全"]) expect(html).toContain(s);
    expect(html).not.toContain("b***@mail.example</h3><ul></ul>");
    expect(buttons(html)).toEqual(["补拉这一天", "补拉这几天", "补拉这几天"]);
    expect(html).toContain('aria-label="补拉这几天：ab***@mail.example，11/3 – 11/8，6 天没拉过"');
    expect(gaps([box()])).toBe('<p class="field-hint">最近 90 天（不算今天）的信都拉过了。</p>');
    expect(gaps([])).toBe("");
  });

  it("段数多先列三段；正在拉的时候点不了", () => {
    const many = [1, 2, 3, 4, 5].map((d) => ({ from: `2026-12-0${d}`, to: `2026-12-0${d}`, days: 1 }));
    expect(buttons(gaps([box({ gaps: many })]))).toEqual(["补拉这一天", "补拉这一天", "补拉这一天", "还有 2 段"]);
    expect(gaps([box({ gaps: many.slice(0, 1) })], { busy: true })).toMatch(/<button[^>]*disabled=""[^>]*>补拉这一天/);
  });
});

describe("认错了，归过去以后", () => {
  it("原来那单被改过什么列出来，写明没有自动改回；没改到的、没记下来的照实写", () => {
    const html = renderToStaticMarkup(h(MailMovedLeft, {
      onOpenOrder: nop,
      result: { ok: true, said: "归到「DEMO 灯」了", left: [{ orderId: "o1", name: "DEMO 杯", lines: ["预计到货：空 → 2026-12-30"], sure: true }, { orderId: "o2", name: "DEMO 盘", lines: [], sure: false }, { orderId: "o3", name: "DEMO 碗", lines: [], sure: true }] },
    }));
    expect(html).toContain("归到「DEMO 灯」了");
    expect(html).toContain("看板没有自动改回");
    expect(html).toContain("<li>预计到货：空 → 2026-12-30</li>");
    expect(html.match(/这封信当时改过什么没有记下来，请打开那一单看一眼。/g)).toHaveLength(1);
    expect(html.match(/当时没改到东西。/g)).toHaveLength(1);
    expect(buttons(html)).toEqual(["DEMO 杯", "DEMO 盘", "DEMO 碗"]);
  });
});

describe("设置里记住的发件人", () => {
  const card = (senders: MailSenderRule[]) => wrap(h(MailSenders), (qc) => qc.setQueryData(MAIL_SENDERS_KEY, senders));
  it("一行一个，能取消；没有时说从哪里记", () => {
    const html = card([{ address: "news@shop.example", rule: "useless", at: "2026-12-20T00:00:00Z" }, { address: "ship@post.example", rule: "useful", at: "2026-12-21T00:00:00Z" }]);
    expect(html).toContain("news@shop.example");
    expect(html).toContain("都当「没用」 · 2026-12-20 记的");
    expect(html).toContain("都当「有用」");
    expect(html).toContain('aria-label="取消：news@shop.example"');
    expect(buttons(html)).toEqual(["取消", "取消"]);
    expect(card([])).toContain("还没有。在「收到的邮件」里点");
  });
});
