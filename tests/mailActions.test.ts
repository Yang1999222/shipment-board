/** v3.15.0 「收到的邮件」里点的每一下：成了说一句、能撤销，没成把原因说出来。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailRow } from "../shared/contracts/mailInbox.ts";
import { mailActions, type SenderOffer } from "../src/lib/mailActions.ts";

const row = (over: Partial<MailRow> = {}): MailRow => ({
  ref: { id: "m1", subject: "DEMO 上新", sender: "news@shop.example", at: "2026-12-28T01:30:00Z", hasText: false, boxes: [], messageId: null },
  state: "other", why: "没写单号", orders: [], reviewId: null, mark: null, note: "", mailbox: "ab***@mail.example", cleared: false, moved: false,
  can: { useful: true, move: false }, address: "news@shop.example", rule: null, ...over,
});

const replies: { status?: number; body: unknown }[] = [];
const sent: { path: string; method: string; body: unknown }[] = [];
type Told = { text: string; tone?: string; action?: { label: string; run: () => void } };
let told: Told[];
let offers: (SenderOffer | null)[];
let picks: string[];
let changed: string[][];
let working: string[];
const opened: string[] = [];
const make = () => {
  told = []; offers = []; picks = []; changed = []; working = [];
  opened.length = 0;
  return mailActions({
    notify: (text, tone, action) => void told.push({ text, tone, action }),
    working: (ids, on) => void working.push(`${on ? "+" : "-"}${ids.join()}`),
    changed: async (ids) => void changed.push(ids),
    offer: (o) => void offers.push(o),
    pick: (m, why) => void picks.push(`${m.ref.id}:${why}`),
    openOrder: (id) => void opened.push(`order:${id}`),
    openReview: (id) => void opened.push(`review:${id}`),
  });
};
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  sent.length = replies.length = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    sent.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = replies.shift() ?? { body: { ok: true } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("标记", () => {
  const undo = { before: [{ id: "m1", mark: null, note: "" }], reviews: ["r1"] };

  it("标没用：说一句，旁边问要不要以后都这样；点撤销原样退回，也不再问", async () => {
    replies.push({ body: { ok: true, said: "标成没用了，核实队列里那一条一起收了", undo } });
    const act = make();
    expect(await act.mark([row()], { mark: "useless" })).toBe(true);
    expect(sent[0]).toEqual({ path: "/api/mail/marks", method: "POST", body: { ids: ["m1"], mark: "useless" } });
    expect(told[0]).toMatchObject({ text: "标成没用了，核实队列里那一条一起收了", action: { label: "撤销" } });
    expect(offers).toEqual([{ mailId: "m1", address: "news@shop.example", rule: "useless", before: null, mails: 1, other: true }]);
    expect(changed).toEqual([[]]);
    expect(working).toEqual(["+m1", "-m1"]);
    replies.push({ body: { ok: true, said: "撤销了，回到刚才的样子" } });
    told[0]!.action!.run();
    await settle();
    expect(sent[1]).toEqual({ path: "/api/mail/marks/undo", method: "POST", body: undo });
    expect(told[1]!.text).toBe("撤销了，回到刚才的样子");
    expect(offers.at(-1)).toBeNull();
    expect(changed).toHaveLength(2);
  });

  it("标要处理、去掉标记、只写备注：不问发件人", async () => {
    const act = make();
    for (const change of [{ mark: "todo" as const }, { mark: null }, { note: "问转运商" }]) {
      replies.push({ body: { ok: true, said: "记下了", undo } });
      await act.mark([row()], change);
    }
    expect(sent.map((s) => s.body)).toEqual([{ ids: ["m1"], mark: "todo" }, { ids: ["m1"], mark: null }, { ids: ["m1"], note: "问转运商" }]);
    expect(offers).toEqual([null, null, null]);
  });

  it("没标上、没撤销成：说原因，不当成标好了", async () => {
    const act = make();
    replies.push({ status: 400, body: { ok: false, message: "这封信已经不在了" } });
    expect(await act.mark([row()], { mark: "done" })).toBe(false);
    expect(told).toEqual([{ text: "这封信已经不在了", tone: "error", action: undefined }]);
    expect(changed).toEqual([]);
    expect(working).toEqual(["+m1", "-m1"]);
    replies.push({ body: { ok: true, said: "记下了", undo } }, { status: 500, body: { ok: false, message: "没撤销成，再点一次" } });
    await act.mark([row()], { mark: "done" });
    told.at(-1)!.action!.run();
    await settle();
    expect(told.at(-1)).toMatchObject({ text: "没撤销成，再点一次", tone: "error" });
  });

  it("标好了、刷新没成：不说没成", async () => {
    replies.push({ body: { ok: true, said: "记下了", undo } });
    told = [];
    const act = mailActions({ notify: (text, tone) => void told.push({ text, tone }), working: () => {}, changed: () => Promise.reject(new Error("拉取订单失败")), offer: () => {}, pick: () => {}, openOrder: () => {}, openReview: () => {} });
    expect(await act.mark([row()], { mark: "done" })).toBe(true);
    expect(told.map((t) => t.text)).toEqual(["记下了"]);
  });
});

describe("这封有用 / 再读一次", () => {
  it("归到单上了：能点去看那一单，问以后都这样；进了核实队列：能点去核实", async () => {
    const act = make();
    replies.push({ body: { ok: true, said: "归到「DEMO 杯」了", state: "known", orderId: "o1", reviewId: null } });
    await act.readAgain(row());
    expect(told[0]).toMatchObject({ text: "归到「DEMO 杯」了", action: { label: "看这一单" } });
    told[0]!.action!.run();
    expect(offers).toEqual([{ mailId: "m1", address: "news@shop.example", rule: "useful", before: null, mails: 1, other: true }]);
    expect(changed).toEqual([["o1"]]);
    replies.push({ body: { ok: true, said: "还是认不出，放进核实队列了", state: "review", orderId: null, reviewId: "r9" } });
    await act.readAgain(row());
    expect(told[1]!.action!.label).toBe("去核实");
    told[1]!.action!.run();
    expect(opened).toEqual(["order:o1", "review:r9"]);
  });

  it("没读成功的再读一次：不问发件人", async () => {
    const act = make();
    replies.push({ body: { ok: true, said: "读好了", state: "payment", orderId: null, reviewId: null } });
    await act.readAgain(row({ state: "failed" }));
    expect(told[0]).toMatchObject({ text: "读好了", action: undefined });
    expect(offers).toEqual([null]);
  });

  it("邮箱里没有了、登不上邮箱：让人直接选订单；别的没成、点得太快：说原因", async () => {
    const act = make();
    for (const [code, message] of [["gone", "邮箱里也没有这封了"], ["mailbox", "邮箱现在登不上"]]) {
      replies.push({ status: 409, body: { ok: false, code, message } });
      expect(await act.readAgain(row())).toBe(false);
    }
    expect(picks).toEqual(["m1:邮箱里也没有这封了", "m1:邮箱现在登不上"]);
    expect(told).toEqual([]);
    for (const status of [409, 429]) {
      replies.push({ status, body: { ok: false, code: "bad", message: `没读成 ${status}` } });
      expect(await act.readAgain(row())).toBe(false);
    }
    expect(told.map((t) => [t.text, t.tone])).toEqual([["没读成 409", "error"], ["没读成 429", "error"]]);
    expect(picks).toHaveLength(2);
    // 也能不读了，直接选；这封信现在的样子重读一遍
    told[0]!.action!.run();
    expect(picks.at(-1)).toBe("m1:没读成 409");
    expect(changed).toEqual([[], []]);
  });
});

describe("以后这个发件人都这样", () => {
  const offer: SenderOffer = { mailId: "m1", address: "news@shop.example", rule: "useless", before: null, mails: 1, other: true };

  it("点了才记；撤销就忘掉，本来记的是另一样的改回去", async () => {
    const act = make();
    replies.push({ body: { ok: true, said: "记住了：以后都收起来" } }, { body: { ok: true, said: "取消了" } });
    await act.remember(offer);
    expect(sent[0]).toEqual({ path: "/api/mail/senders", method: "POST", body: { mailId: "m1", rule: "useless" } });
    expect(told[0]!.text).toBe("记住了：以后都收起来。在「设置 → 数据接入」里能取消");
    expect(offers).toEqual([null]);
    told[0]!.action!.run();
    await settle();
    expect(sent[1]).toEqual({ path: "/api/mail/senders", method: "DELETE", body: { address: "news@shop.example" } });
    expect(told[1]!.text).toBe("取消了");
    await act.remember({ ...offer, before: "useful" });
    told.at(-1)!.action!.run();
    await settle();
    expect(sent.at(-1)!.body).toEqual({ mailId: "m1", rule: "useful" });
  });

  it("没记上：说原因，那句问话还在，能再点；不能记的，再点也一样，不留着问", async () => {
    const act = make();
    replies.push({ status: 500, body: { ok: false, message: "看板这会儿太忙，再点一次" } });
    await act.remember(offer);
    expect(told).toMatchObject([{ text: "看板这会儿太忙，再点一次", tone: "error" }]);
    expect(offers).toEqual([]);
    replies.push({ status: 409, body: { ok: false, message: "这个地址有 3 封信是买货的，不能整个当成没用" } });
    await act.remember(offer);
    expect(told.at(-1)).toMatchObject({ text: "这个地址有 3 封信是买货的，不能整个当成没用", tone: "error" });
    expect(offers).toEqual([null]);
  });
});

describe("认错了", () => {
  it("归过去以后，新的那单、原来那单都重读；从「这封有用」来的再问发件人", async () => {
    const act = make();
    const done = { ok: true as const, said: "归到「DEMO 灯」了", left: [{ orderId: "o1", name: "DEMO 杯", lines: ["状态改回「在途」"], sure: true }] };
    await act.moved(row(), "o2", done);
    expect(changed).toEqual([["o2", "o1"]]);
    expect(offers).toEqual([null]);
    // 有要人看的留在抽屉里写，不再弹提示
    expect(told).toEqual([]);
    await act.moved(row(), "o2", { ...done, left: [] }, true);
    expect(told.map((t) => t.text)).toEqual(["归到「DEMO 灯」了"]);
    expect(offers.at(-1)).toMatchObject({ rule: "useful" });
    // 当时没改到东西：不用打开看，说一句就够
    await act.moved(row(), "o2", { ...done, left: [{ ...done.left[0]!, lines: [] }] });
    expect(told.at(-1)!.text).toBe("归到「DEMO 灯」了。原来那一单当时没被它改过，不用管");
    expect(changed.at(-1)).toEqual(["o2", "o1"]);
  });
});
