/** v3.15.0 「收到的邮件」：接口函数发出去的样子、出错时给人看的话。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchMailCoverage, fetchMailInbox, fetchMailSenders, forgetMailSender, markMails, mailInboxKey, moveMail, readMailAgain, rememberMailSender, undoMailMarks,
} from "../src/lib/mailInboxApi.ts";
import { TRADE_KEY } from "../src/lib/stockApi.ts";

const sent: { path: string; method: string; body: unknown }[] = [];
function answer(body: unknown, status = 200) {
  sent.length = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    sent.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
}
afterEach(() => vi.unstubAllGlobals());

describe("收到的邮件 · 接口", () => {
  it("列信：只带填了的条件", async () => {
    answer({ ok: true, mails: [], next: null });
    await fetchMailInbox({});
    expect(sent[0]!.path).toBe("/api/mail/inbox");
    await fetchMailInbox({ state: "missed", mark: "todo", run: "last", mailbox: "box1", q: "DEMO 杯&x", after: "c1", limit: 50, id: "m1" });
    const u = new URL(sent[1]!.path, "http://x.example");
    expect(Object.fromEntries(u.searchParams)).toEqual({ state: "missed", mark: "todo", run: "last", mailbox: "box1", q: "DEMO 杯&x", after: "c1", limit: "50", id: "m1" });
    await fetchMailInbox({ q: "", mailbox: undefined });
    expect(sent[2]!.path).toBe("/api/mail/inbox");
  });

  it("单子变了跟着重读：key 以 TRADE_KEY 开头", () => {
    expect(mailInboxKey({ state: "other" }).slice(0, TRADE_KEY.length)).toEqual([...TRADE_KEY]);
  });

  it("标记、撤销、记住和取消发件人、补拉的日子", async () => {
    answer({ ok: true, said: "标好了", undo: { before: [], reviews: [] } });
    expect((await markMails({ ids: ["m1", "m2"], mark: "useless" })).said).toBe("标好了");
    expect(sent[0]).toEqual({ path: "/api/mail/marks", method: "POST", body: { ids: ["m1", "m2"], mark: "useless" } });
    await markMails({ ids: ["m1"], mark: null });
    expect(sent[1]!.body).toEqual({ ids: ["m1"], mark: null });
    const undo = { before: [{ id: "m1", mark: "todo" as const, note: "问转运商" }], reviews: ["r1"] };
    await undoMailMarks(undo);
    expect(sent[2]).toEqual({ path: "/api/mail/marks/undo", method: "POST", body: undo });
    await rememberMailSender("m1", "useless");
    expect(sent[3]).toEqual({ path: "/api/mail/senders", method: "POST", body: { mailId: "m1", rule: "useless" } });
    await forgetMailSender("news@shop.example");
    expect(sent[4]).toEqual({ path: "/api/mail/senders", method: "DELETE", body: { address: "news@shop.example" } });
    answer({ ok: true, senders: [{ address: "news@shop.example", rule: "useless", at: "2026-12-20T00:00:00Z" }] });
    expect((await fetchMailSenders()).map((s) => s.address)).toEqual(["news@shop.example"]);
    answer({ ok: true, mailboxes: [{ id: "box1", label: "ab***@mail.example", gaps: [], unsure: [] }] });
    expect(await fetchMailCoverage()).toHaveLength(1);
    expect(sent[0]!.path).toBe("/api/mail/coverage");
  });

  it("这封有用：邮箱里没有了、连不上邮箱，都照服务端说的给，不当成出错", async () => {
    answer({ ok: true, said: "归到「DEMO 杯」了", state: "known", orderId: "o1", reviewId: null });
    expect(await readMailAgain("m/1")).toMatchObject({ ok: true, orderId: "o1" });
    expect(sent[0]).toMatchObject({ path: "/api/mail/sources/m%2F1/useful", method: "POST" });
    for (const [code, status] of [["gone", 409], ["mailbox", 409], ["bad", 429], ["gone", 200]] as const) {
      answer({ ok: false, code, message: "邮箱里也没有这封了" }, status);
      expect(await readMailAgain("m1")).toEqual({ ok: false, code, message: "邮箱里也没有这封了" });
    }
  });

  it("认错了：带上选的那一单", async () => {
    answer({ ok: true, said: "归到「DEMO 灯」了", left: [] });
    await moveMail("m1", "o2");
    expect(sent[0]).toEqual({ path: "/api/mail/sources/m1/move", method: "POST", body: { orderId: "o2" } });
  });

  it("没成：把服务端的话给人看；没写原因、连不上也有话说", async () => {
    answer({ ok: false, message: "这一单已经删了，换一单" }, 404);
    await expect(moveMail("m1", "o2")).rejects.toThrow("这一单已经删了，换一单");
    await expect(readMailAgain("m1")).rejects.toThrow("这一单已经删了，换一单");
    answer("<html>", 500);
    await expect(markMails({ ids: ["m1"], mark: "done" })).rejects.toThrow("没成功（HTTP 500）");
    await expect(readMailAgain("m1")).rejects.toThrow("没成功（HTTP 500）");
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(fetchMailInbox({})).rejects.toThrow("连不上看板");
    await expect(readMailAgain("m1")).rejects.toThrow("连不上看板");
  });
});
