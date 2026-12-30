/**
 * v3.15 「收到的邮件」：每封信的状态、这一次拉的、标记和待办、认错了改归属、这封有用、
 * 记住发件人、满 90 天清标题。全部用编造的邮箱和邮件，imapflow 换成假的，不联网。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";

type FakeMail = { uid: number; id: string; subject: string; body: string; date: Date; from: string };
const fake = vi.hoisted(() => ({ mails: [] as unknown[], logins: 0, fetched: [] as number[], header: true }));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { exists: 0, uidValidity: "1", uidNext: 1000 };
    get box() {
      return fake.mails as FakeMail[];
    }
    on() {}
    async connect() {
      fake.logins += 1;
      this.mailbox = { exists: this.box.length, uidValidity: "1", uidNext: 1000 };
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async search(q: { uid?: string; since?: Date; before?: Date; header?: { "message-id"?: string } }) {
      if (q.header) return fake.header ? this.box.filter((m) => m.id === q.header!["message-id"]).map((m) => m.uid) : [];
      return this.box
        .filter((m) => (q.uid ? m.uid >= Number(q.uid.split(":")[0]) : true))
        .filter((m) => (q.since ? m.date >= q.since : true) && (q.before ? m.date < q.before : true))
        .map((m) => m.uid);
    }
    async *fetch(uids: number[], q: { source?: boolean }) {
      for (const uid of uids) {
        const m = this.box.find((x) => x.uid === uid)!;
        if (q.source) fake.fetched.push(uid);
        const head = [`Message-ID: <${m.id}>`, `From: ${m.from}`, `Subject: ${m.subject}`, "Content-Type: text/plain; charset=utf-8", `Date: ${m.date.toUTCString()}`];
        yield { uid, internalDate: m.date, envelope: { messageId: `<${m.id}>`, subject: m.subject }, ...(q.source ? { source: Buffer.from(`${head.join("\r\n")}\r\n\r\n${m.body}\r\n`) } : {}) };
      }
    }
    async logout() {}
    close() {}
  },
}));

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { auditLogs, mailMarks, orders, reviewItems, sourceRecords, tasks } = await import("../../server/db/schema.ts");
const { resetMailLiveState } = await import("../../server/services/mailIngest/liveState.ts");
const { syncMailInbox } = await import("../../server/services/mailIngest/imapSync.ts");
const { processSourceRecord } = await import("../../server/services/mailIngest/process.ts");
const { upsertSourceRecord } = await import("../../server/services/mailIngest/sourceStore.ts");
const { mailInbox, mailRowsById, statesFrom } = await import("../../server/services/mailInbox/list.ts");
const { markMails, undoMarks } = await import("../../server/services/mailInbox/marks.ts");
const { dropSender, listSenders, saveSender } = await import("../../server/services/mailInbox/senders.ts");
const { moveMail } = await import("../../server/services/mailIngest/move.ts");
const { mailIsUseful } = await import("../../server/services/mailIngest/useful.ts");
const { clearOldTitles } = await import("../../server/services/mailIngest/oldTitles.ts");
const { mailsOfOrders } = await import("../../server/services/mailIngest/mailRefs.ts");
const { resolveReviewItem } = await import("../../server/services/reviewItems.ts");
const { completeTask, listTasks, reopenTask } = await import("../../server/services/tasks.ts");
const { boardCalendarItems } = await import("../../server/services/google/calendarSync.ts");
const { exportLedgerBackup, importLedgerBackup } = await import("../../server/services/ledgerBackup.ts");
const { createOrder, getOrder } = await import("../../server/services/orders.ts");

const DAY = 86_400_000;
const SHOP = '"Amazon.co.uk" <auto-confirm@amazon.co.uk>';
const NEWS = "Demo Mall <news@mall.example>";
let db: Awaited<ReturnType<typeof createMemoryDb>>["db"];
let client: PGlite;
let dir = "";
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "mail-inbox-"));
  vi.stubEnv("APP_SETTINGS_FILE", join(dir, "settings.json"));
  writeFileSync(join(dir, "settings.json"), "{}");
  vi.stubEnv("MAIL_PROVIDER", "qq");
  vi.stubEnv("MAIL_USER", "alice.demo@qq.com");
  vi.stubEnv("MAIL_AUTH_CODE", "CODEAAAA-7f3k9q");
  vi.stubEnv("MAIL_HOST", "127.0.0.1");
  const mem = await createMemoryDb();
  db = mem.db;
  client = mem.client;
  await applyMigrations(db);
});
afterAll(async () => {
  await client.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  resetMailLiveState();
  Object.assign(fake, { mails: [], logins: 0, fetched: [], header: true });
  await db.execute(sql`TRUNCATE source_records, mail_marks, mail_sender_rules, mail_coverage, review_items, tasks, orders, packages, audit_logs, sync_runs, mail_checkpoints, events CASCADE`);
});

const no = () => `202-${String(1000000 + ++seq)}-${String(2000000 + seq)}`;
const fakeMail = (over: Partial<FakeMail> = {}): FakeMail => ({ uid: ++seq, id: `demo-${seq}@example.com`, subject: `Demo weekly ${seq}`, body: `Demo newsletter ${seq}`, date: new Date(Date.now() - 3_600_000 - seq * 1000), from: NEWS, ...over });
const confirm = (orderNo: string, over: Partial<FakeMail> = {}) => fakeMail({ from: SHOP, subject: `Your Amazon.co.uk order #${orderNo}`, body: `Order Confirmation\nOrder #${orderNo}\nAcme Tea Kettle\nQuantity: 1\nOrder Total: £49.00`, ...over });

/** 直接存一封，照收信的路处理 */
async function take(m: Partial<FakeMail> = {}) {
  const x = fakeMail(m);
  const w = await upsertSourceRecord(db, { source: "qq_mail", externalId: x.id, receivedAt: x.date, subject: x.subject, rawText: x.body, sender: x.from });
  if (!w.inserted) throw new Error(w.reason);
  await processSourceRecord(db, w.record.id);
  return w.record.id;
}
const rowOf = async (id: string) => (await mailRowsById(db, [id]))[0]!;
const only = async (orderNo: string) => (await db.select().from(orders).where(eq(orders.orderNo, orderNo)))[0]!;

const DEAD = { subject: "Your parcel has shipped", body: "Your parcel has shipped. Thank you for shopping.", from: "Acme Shop <hello@acme.example>" };
const ASK = { subject: "请补充清关资料", body: "转运单号：ZY9000001001", from: "MyUS <service@myus.com>" };
const PAY = { subject: "信用卡账单", body: "招商银行信用卡还款提醒", from: "Demo Pay <pay@pay.example>" };

describe("每封信是什么状态", () => {
  it("认出来的、没认出来的、付款通知、无关的分开数；无关的不在默认列表里", async () => {
    const a = no();
    const known = await take(confirm(a));
    const missed = await take(DEAD);
    const pay = await take(PAY);
    const other = await take();
    const box = await mailInbox(db, {});
    expect(box.counts).toEqual({ known: 1, review: 0, missed: 1, payment: 1, failed: 0, other: 1 });
    expect(box.mails.map((m) => m.ref.id).sort()).toEqual([known, missed, pay].sort());
    expect((await mailInbox(db, { state: "other" })).mails.map((m) => m.ref.id)).toEqual([other]);
    const k = await rowOf(known);
    expect(k.orders).toEqual([{ id: (await only(a)).id, name: expect.stringContaining(a), no: a }]);
    expect(k.why).toContain("建的单");
    expect((await rowOf(missed)).why).toContain("没有订单号");
    expect(k.can).toEqual({ useful: false, move: true });
    expect((await rowOf(other)).can).toEqual({ useful: true, move: false });
  });

  it("当成无关、信里却写着亚马逊订单号的，算没认出来，不藏起来", async () => {
    const id = await take({ subject: "Tell us what you think", body: `About your purchase ${no()}: rate it now.`, from: "Demo Reviews <r@reviews.example>" });
    expect(await rowOf(id)).toMatchObject({ state: "missed", why: expect.stringContaining("亚马逊订单号") });
  });

  it("信里写的那一单看板里已经有：算已识别，点得到那一单，单子不动；单删了又算没认出来", async () => {
    const [a, b] = [no(), no()];
    await take(confirm(a));
    const order = await only(a);
    const about = await take({ subject: "Tell us what you think", body: `About your purchase ${a}: rate it now.`, from: "Demo Reviews <r@reviews.example>" });
    expect(await rowOf(about)).toMatchObject({ state: "known", why: "信里提到看板里已有的单，单子没有改动", orders: [{ id: order.id, no: a }], can: { useful: true, move: false } });
    // 提到两单、有一单看板里没有：还是要人看
    const both = await take({ subject: "Tell us what you think", body: `About ${a} and ${b}: rate them now.`, from: "Demo Reviews <r@reviews.example>" });
    expect((await rowOf(both)).state).toBe("missed");
    // 拆成「号-2」的也认
    await createOrder(db, { platform: "Amazon.co.uk", orderNo: `${b}-2` });
    expect((await rowOf(both)).orders.map((o) => o.no).sort()).toEqual([a, `${b}-2`].sort());
    // 没归过单的发件人，照样能整个记成没用
    expect(await statesFrom(db, "r@reviews.example")).toEqual({ known: 0, review: 0 });
    // 标了没用照样收起来
    await markMails(db, { ids: [about], mark: "useless" }, "demo");
    expect((await rowOf(about)).state).toBe("other");
    await db.execute(sql`DELETE FROM orders WHERE id = ${order.id}::uuid`);
    expect((await rowOf(both)).state).toBe("missed");
  });

  it("没读出单号的广告收进无关的、不用寄东西的收据算付款通知；真可能买了东西的还列着", async () => {
    const ad = await take({ subject: "Your body deserves better", body: "Your body deserves better, so order now. 20% off applies to the entire order. See order details. Free shipping and delivery. Unsubscribe here.", from: "Acme Health <hi@health.example>" });
    const receipt = await take({ subject: "Your receipt from Demo Soft", body: "Your Demo Soft order is paid. Receipt number R-DEMO. Subtotal $9.00. Unsubscribe", from: "Demo Soft <pay@soft.example>" });
    const goods = await take({ subject: "Your receipt from Demo Shop", body: "Your Demo Shop order is paid. We will ship it to your address soon. Unsubscribe", from: "Demo Shop <pay@shop.example>" });
    const box = await mailInbox(db, {});
    expect(box.counts).toMatchObject({ missed: 1, payment: 1, other: 1 });
    expect(await rowOf(ad)).toMatchObject({ state: "other", why: "像广告：能退订，没提到你的单", can: { useful: true } });
    expect(await rowOf(receipt)).toMatchObject({ state: "payment", why: expect.stringContaining("收据") });
    expect((await rowOf(goods)).state).toBe("missed");
  });

  it("指定要哪一封：不管哪种状态，别的条件都不看；没有的、乱写的是空的", async () => {
    const id = await take();
    await take(DEAD);
    expect((await mailInbox(db, { id, state: "known", q: "没有的字" })).mails.map((m) => m.ref.id)).toEqual([id]);
    expect((await mailInbox(db, { id: "00000000-0000-4000-8000-000000000001" })).mails).toEqual([]);
    expect((await mailInbox(db, { id: "x' or 1=1" })).mails).toEqual([]);
  });

  it("单子删了，信上写明，不给点", async () => {
    const a = no();
    const id = await take(confirm(a));
    await db.delete(orders).where(eq(orders.orderNo, a));
    expect((await rowOf(id)).orders).toEqual([{ id: expect.any(String), name: "那一单已经删了", no: null, gone: true }]);
  });

  it("翻页不重不漏，搜得到标题和发件人，% 不当通配", async () => {
    const at = new Date(Date.now() - DAY);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await take({ ...DEAD, subject: `Parcel has shipped 50% ${i}`, date: i < 4 ? at : new Date(at.getTime() + i * 1000) }));
    const got: string[] = [];
    let after: string | undefined;
    do {
      const page = await mailInbox(db, { limit: 3, after });
      got.push(...page.mails.map((m) => m.ref.id));
      after = page.next ?? undefined;
    } while (after);
    expect(got).toHaveLength(7);
    expect(new Set(got)).toEqual(new Set(ids));
    expect((await mailInbox(db, { q: "50% 3" })).mails).toHaveLength(1);
    expect((await mailInbox(db, { q: "ACME.example" })).mails).toHaveLength(7);
    expect((await mailInbox(db, { q: "5%0" })).mails).toHaveLength(0);
    // 单号写在正文里的也找得到
    const a = no();
    const id = await take(confirm(a, { subject: "Thanks for your order" }));
    expect((await mailInbox(db, { q: a })).mails.map((m) => m.ref.id)).toEqual([id]);
  });
});

describe("这一次拉的", () => {
  it("第一次只读最新几封：没读的里面最新那封以后才算拉过，挪进来的旧信不算数", async () => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    const at = (days: number) => new Date(now - days * DAY);
    fake.mails = [5, 3, 1, 60].map((days) => ({ ...(fakeMail() as FakeMail), date: at(days) }));
    await syncMailInbox(db, { mode: "manual", limit: 2 });
    const [row] = (await db.execute(sql`SELECT kind, from_at FROM mail_coverage`)).rows as { kind: string; from_at: string }[];
    expect(row!.kind).toBe("chain");
    expect(new Date(row!.from_at).toISOString()).toBe(at(3).toISOString());
  });

  it("拉完带回各种状态几封；只看最近一次、只看哪个邮箱", async () => {
    const old = await take(DEAD);
    fake.mails = [confirm(no()), fakeMail(DEAD), fakeMail(), fakeMail()];
    const r = await syncMailInbox(db, { mode: "manual" });
    expect(r).toMatchObject({ ok: true, inserted: 4, counts: { known: 1, missed: 1, other: 2, review: 0, payment: 0, failed: 0 } });
    const last = await mailInbox(db, { run: "last" });
    expect(last.run).toMatchObject({ id: (r as { runId: string }).runId, total: 4 });
    expect(last.counts.other).toBe(2);
    expect(last.mails).toHaveLength(2);
    expect(last.mails.map((m) => m.ref.id)).not.toContain(old);
    const box = last.mailboxes.find((b) => !b.id.startsWith("source:"))!;
    expect((await mailInbox(db, { mailbox: box.id })).mails).toHaveLength(2);
    expect((await mailInbox(db, { mailbox: "source:qq_mail" })).mails.map((m) => m.ref.id)).toEqual([old]);
    // 地址是打码的
    expect(JSON.stringify(last)).not.toContain("alice.demo@qq.com");
    // 编造的编号、不存在的那一次：空的，不报错
    expect((await mailInbox(db, { run: "'; drop table orders" })).mails).toEqual([]);
  });
});

describe("标记", () => {
  it("要处理进待办，待办勾完就是已处理，恢复待办又变回来", async () => {
    const id = await take(DEAD);
    const done = await markMails(db, { ids: [id], mark: "todo", note: "问客服" }, "u");
    expect(done).toMatchObject({ ok: true, said: "放进待办了" });
    const [t] = await listTasks(db);
    expect(t).toMatchObject({ source: "mail", sourceRecordId: id, title: expect.stringContaining("问客服") });
    expect((await rowOf(id)).mark).toBe("todo");
    await completeTask(db, t!.id);
    expect((await rowOf(id)).mark).toBe("done");
    expect((await mailInbox(db, { mark: "done" })).mails).toHaveLength(1);
    await reopenTask(db, t!.id);
    expect((await rowOf(id)).mark).toBe("todo");
    // 在信上标已处理，待办跟着收
    await markMails(db, { ids: [id], mark: "done" }, "u");
    expect(await listTasks(db)).toHaveLength(0);
    expect((await rowOf(id)).note).toBe("问客服");
    // 再标要处理，用回原来那条，不多一条
    await markMails(db, { ids: [id], mark: "todo" }, "u");
    expect(await db.select().from(tasks)).toHaveLength(1);
  });

  it("信上来的待办不发到 Google 日历", async () => {
    const id = await take({ ...DEAD, subject: "Secret parcel has shipped" });
    await markMails(db, { ids: [id], mark: "todo" }, "u");
    expect(JSON.stringify(await boardCalendarItems(db))).not.toContain("Secret");
  });

  it("在核实队列里的：要处理不另加待办；没用一起收掉，撤销都放回来", async () => {
    const id = await take(ASK);
    expect((await rowOf(id)).state).toBe("review");
    const before = (await db.select().from(tasks)).length;
    const said = await markMails(db, { ids: [id], mark: "todo" }, "u");
    expect(said).toMatchObject({ ok: true, said: expect.stringContaining("没有另加") });
    expect(await db.select().from(tasks)).toHaveLength(before);
    const useless = await markMails(db, { ids: [id], mark: "useless" }, "u");
    expect(useless).toMatchObject({ ok: true, undo: { reviews: [expect.any(String)] } });
    expect(await rowOf(id)).toMatchObject({ state: "other", mark: "useless", reviewId: null });
    expect(await listTasks(db)).toHaveLength(0);
    if (!useless.ok) throw new Error();
    expect(await undoMarks(db, useless.undo, "u")).toMatchObject({ ok: true });
    expect(await rowOf(id)).toMatchObject({ state: "review", mark: "todo" });
    expect(await listTasks(db)).toHaveLength(before);
    expect((await db.select().from(reviewItems)).every((r) => r.status === "open")).toBe(true);
  });

  it("没认出来的标没用，挪到无关里；撤销、去掉标记不留痕迹", async () => {
    const id = await take(DEAD);
    const r = await markMails(db, { ids: [id], mark: "useless" }, "u");
    expect((await rowOf(id)).state).toBe("other");
    if (!r.ok) throw new Error();
    await undoMarks(db, r.undo, "u");
    expect(await rowOf(id)).toMatchObject({ state: "missed", mark: null });
    expect(await db.select().from(mailMarks)).toHaveLength(0);
  });

  it("已经归到单上的标没用，只是个记号，单子不动", async () => {
    const a = no();
    const id = await take(confirm(a));
    const was = await getOrder(db, (await only(a)).id);
    await markMails(db, { ids: [id], mark: "useless" }, "u");
    expect(await rowOf(id)).toMatchObject({ state: "known", mark: "useless" });
    expect(await getOrder(db, (await only(a)).id)).toEqual(was);
  });

  it("几封一起标；乱填的、太多的、太长的说清楚", async () => {
    const ids = [await take(DEAD), await take(DEAD), await take(PAY)];
    expect(await markMails(db, { ids, mark: "todo" }, "u")).toMatchObject({ ok: true, said: "3 封放进待办了" });
    expect(await listTasks(db)).toHaveLength(3);
    for (const bad of [{}, { ids: ["x"], mark: "todo" }, { ids, mark: "star" }, { ids, note: 3 }, { ids }, { ids, note: "长".repeat(201) }]) expect(await markMails(db, bad, "u")).toMatchObject({ ok: false, message: expect.any(String) });
  });

  it("只改备注，标记不变；写了又清空的不留", async () => {
    const id = await take(DEAD);
    await markMails(db, { ids: [id], note: " 等 回信 " }, "u");
    expect(await rowOf(id)).toMatchObject({ mark: null, note: "等 回信" });
    await markMails(db, { ids: [id], note: "" }, "u");
    expect(await db.select().from(mailMarks)).toHaveLength(0);
  });
});

describe("认错了", () => {
  it("改归到选的那一单；原来那张不动，列出当时改过什么", async () => {
    const [a, b] = [no(), no()];
    const right = await createOrder(db, { platform: "Amazon.co.uk", orderNo: b, items: [{ name: "Acme Mug", quantity: 1 }] });
    await take(confirm(a));
    const ship = await take({ from: SHOP, subject: `Shipped: order ${a}`, body: `Your order #${a} has shipped.\nAcme Tea Kettle\nCarrier: DHL\nTracking number: JD014600009876543210` });
    const wrong = await only(a);
    expect((await rowOf(ship)).orders.map((o) => o.id)).toEqual([wrong.id]);
    const was = await getOrder(db, wrong.id);
    const done = await moveMail(db, ship, right.order!.id, "u");
    expect(done).toMatchObject({ ok: true, left: [{ orderId: wrong.id, sure: true }] });
    if (!done.ok) throw new Error();
    expect(done.left[0]!.lines.join()).toContain("包裹");
    expect(await getOrder(db, wrong.id)).toEqual(was);
    expect(await rowOf(ship)).toMatchObject({ state: "known", moved: true, why: "你改过归属", orders: [{ id: right.order!.id }] });
    // 两张单底下列的信跟着变，信里写着旧单号也不再列回去
    const mails = await mailsOfOrders(db, [wrong.id, right.order!.id]);
    expect(mails.get(wrong.id)!.map((m) => m.id)).not.toContain(ship);
    expect(mails.get(right.order!.id)!.map((m) => m.id)).toContain(ship);
    // 再读一遍不会归回来
    await processSourceRecord(db, ship);
    expect((await rowOf(ship)).orders[0]!.id).toBe(right.order!.id);
    // 不多出待办
    expect(await listTasks(db)).toHaveLength(0);
  });

  it("就是这封信建的单，说明可以删；再点回去也行", async () => {
    const [a, b] = [no(), no()];
    const other = await createOrder(db, { platform: "Amazon.co.uk", orderNo: b, items: [{ name: "Acme Mug", quantity: 1 }] });
    const id = await take(confirm(a));
    const first = await only(a);
    const done = await moveMail(db, id, other.order!.id, "u");
    expect(done).toMatchObject({ ok: true, left: [{ sure: true, lines: [expect.stringContaining("照这封信建的")] }] });
    expect(await moveMail(db, id, other.order!.id, "u")).toMatchObject({ ok: false, message: expect.stringContaining("本来就归在") });
    expect(await moveMail(db, id, first.id, "u")).toMatchObject({ ok: true });
    expect((await rowOf(id)).orders[0]!.id).toBe(first.id);
  });

  it("以前没记的照实说；单子没了、没选、还在队列里的说清楚", async () => {
    const [a, b] = [no(), no()];
    await take(confirm(a));
    const right = await createOrder(db, { platform: "Amazon.co.uk", orderNo: b, items: [{ name: "Acme Mug", quantity: 1 }] });
    const ship = await take({ from: SHOP, subject: `Shipped: order ${a}`, body: `Your order #${a} has shipped.\nAcme Tea Kettle` });
    await db.execute(sql`UPDATE source_records SET process_result = process_result - 'changed' WHERE id = ${ship}`);
    expect(await moveMail(db, ship, "nope", "u")).toMatchObject({ ok: false });
    expect(await moveMail(db, ship, "00000000-0000-4000-8000-000000000001", "u")).toMatchObject({ ok: false, message: expect.any(String) });
    expect(await moveMail(db, ship, right.order!.id, "u")).toMatchObject({ ok: true, left: [{ sure: false, lines: [] }] });
    const queued = await take(ASK);
    expect(await moveMail(db, queued, right.order!.id, "u")).toMatchObject({ ok: false, message: expect.stringContaining("核实队列") });
  });
});

describe("这封有用", () => {
  it("没存正文的回邮箱只读这一封，认出来就归单", async () => {
    const a = no();
    // 标题看着像广告，正文里才有货
    const m = fakeMail({ subject: "Demo weekly news", body: "Demo newsletter", from: SHOP });
    fake.mails = [fakeMail(), m, fakeMail()];
    await syncMailInbox(db, { mode: "manual" });
    const id = (await db.select().from(sourceRecords).where(eq(sourceRecords.externalId, m.id)))[0]!.id;
    expect(await rowOf(id)).toMatchObject({ state: "other", ref: { hasText: false } });
    m.body = `Order Confirmation\nOrder #${a}\nAcme Tea Kettle\nQuantity: 1\nOrder Total: £49.00`;
    fake.fetched = [];
    const r = await mailIsUseful(db, id, "u");
    expect(r).toMatchObject({ ok: true, state: "known", said: expect.stringContaining(a) });
    expect(fake.fetched).toEqual([m.uid]);
    expect((await rowOf(id)).orders[0]!.id).toBe((await only(a)).id);
  });

  it("邮箱不支持按编号搜的，照日期找；认不出的进核实队列，不会又被当成没单号收起来", async () => {
    const m = fakeMail(DEAD);
    fake.mails = [m, fakeMail({ date: new Date(Date.now() - 40 * DAY) })];
    fake.header = false;
    const id = await take({ ...m });
    await db.execute(sql`UPDATE source_records SET raw_text = NULL WHERE id = ${id}`);
    fake.fetched = [];
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: true, state: "review", reviewId: expect.any(String) });
    expect(fake.fetched).toEqual([m.uid]);
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: false, code: "bad", message: expect.stringContaining("核实队列") });
  });

  it("邮箱里也没有了：让人选是哪一单，再归过去", async () => {
    const id = await take();
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: false, code: "gone" });
    expect((await rowOf(id)).state).toBe("other");
    const o = await createOrder(db, { platform: "Amazon.co.uk", orderNo: no(), items: [{ name: "Acme Mug", quantity: 1 }] });
    const was = await getOrder(db, o.order!.id);
    expect(await moveMail(db, id, o.order!.id, "u")).toMatchObject({ ok: true, said: expect.stringContaining("没有改动"), left: [] });
    expect(await rowOf(id)).toMatchObject({ state: "known", orders: [{ id: o.order!.id }] });
    expect(await getOrder(db, o.order!.id)).toEqual(was);
  });

  it("付款通知说有用、归到单上，里面的钱不当成实付", async () => {
    const id = await take({ ...PAY, body: `招商银行信用卡还款提醒\n合计 CNY 1234.00` });
    expect((await rowOf(id)).state).toBe("payment");
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: true, state: "review" });
    const o = await createOrder(db, { platform: "Amazon.co.uk", orderNo: no(), items: [{ name: "Acme Mug", quantity: 1 }] });
    const [item] = await db.select().from(reviewItems);
    expect(await resolveReviewItem(db, item!.id, { action: "link_existing", targetOrderId: o.order!.id })).toMatchObject({ ok: true });
    expect((await db.select().from(orders).where(eq(orders.id, o.order!.id)))[0]!.amount).toBeNull();
    expect((await rowOf(id)).orders.map((x) => x.id)).toEqual([o.order!.id]);
  });

  it("标过没用的，点了有用，标记去掉", async () => {
    const m = fakeMail(DEAD);
    const id = await take({ ...m });
    await markMails(db, { ids: [id], mark: "useless", note: "记一下" }, "u");
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: true, state: "review" });
    expect(await rowOf(id)).toMatchObject({ mark: null, note: "记一下" });
  });
});

describe("记住发件人", () => {
  it("没用的收起来，写着看板里单号的照样认；取消以后照原来的规则", async () => {
    const from = "Acme Shop <hello@acme.example>";
    const id = await take(DEAD);
    expect(await saveSender(db, { mailId: id, rule: "useless" }, "u")).toMatchObject({ ok: true });
    expect((await listSenders(db)).senders).toMatchObject([{ address: "hello@acme.example", rule: "useless" }]);
    const next = await take(DEAD);
    expect(await rowOf(next)).toMatchObject({ state: "other", rule: "useless", why: expect.stringContaining("你说过") });
    // 没见过的单：收起来，不建单
    const a = no();
    const fresh = await take({ from, subject: `Your order ${a} has shipped`, body: `Order #${a} has shipped.\nAcme Lamp` });
    expect((await rowOf(fresh)).state).toBe("other");
    expect(await only(a)).toBeUndefined();
    // 看板里有的单：照样认
    await createOrder(db, { platform: "Amazon.co.uk", orderNo: a, items: [{ name: "Acme Lamp", quantity: 1 }] });
    const same = await take({ from, subject: `Your Amazon.co.uk order ${a} has shipped`, body: `Order #${a} has shipped.\nAcme Lamp` });
    expect((await rowOf(same)).orders.map((o) => o.no)).toEqual([a]);
    expect(await dropSender(db, "Hello@Acme.example", "u")).toMatchObject({ ok: true });
    expect((await rowOf(await take(DEAD))).state).toBe("missed");
    expect(await dropSender(db, "hello@acme.example", "u")).toMatchObject({ ok: false });
  });

  it("买货的发件人不能整个当没用；说不清是谁的记不了", async () => {
    const id = await take(confirm(no()));
    expect(await saveSender(db, { mailId: id, rule: "useless" }, "u")).toMatchObject({ ok: false, message: expect.stringContaining("买货") });
    const two = await take({ ...DEAD, from: "a@one.example, b@two.example" });
    expect(await rowOf(two)).toMatchObject({ address: null });
    expect(await saveSender(db, { mailId: two, rule: "useless" }, "u")).toMatchObject({ ok: false });
  });

  it("有用的：以后存正文，读不出单号也进核实队列", async () => {
    const id = await take();
    expect(await saveSender(db, { mailId: id, rule: "useful" }, "u")).toMatchObject({ ok: true });
    const next = await take({ subject: "Demo weekly again", body: "Something new" });
    expect(await rowOf(next)).toMatchObject({ state: "review", ref: { hasText: true } });
  });
});

describe("满 90 天清标题", () => {
  it("只清无关的；标记过的、没认出来的、刚拉进来的旧信不清；再拉到不会重复", async () => {
    const old = new Date(Date.now() - 95 * DAY);
    const gone = fakeMail({ date: old, subject: "Old demo sale" });
    const id = await take(gone);
    const kept = await take({ date: old, subject: "Old demo kept" });
    await markMails(db, { ids: [kept], note: "留着" }, "u");
    const missed = await take({ ...DEAD, date: old });
    const young = await take();
    expect(await clearOldTitles(db)).toBe(1);
    expect(await rowOf(id)).toMatchObject({ cleared: true, ref: { subject: "", sender: null, hasText: false } });
    expect((await rowOf(kept)).ref.subject).toBe("Old demo kept");
    expect((await rowOf(missed)).ref.subject).toBe(DEAD.subject);
    expect((await rowOf(young)).cleared).toBe(false);
    expect(await clearOldTitles(db)).toBe(0);
    expect(await upsertSourceRecord(db, { source: "qq_mail", externalId: gone.id, receivedAt: old, subject: gone.subject, rawText: gone.body, sender: gone.from })).toMatchObject({ inserted: false });
    // 从另一个邮箱又进来同一封：照标题的指纹认得出
    expect(await upsertSourceRecord(db, { source: "gmail", externalId: gone.id, receivedAt: old, subject: gone.subject, rawText: gone.body, sender: gone.from })).toMatchObject({ inserted: false });
    // 昨天才补拉进来的旧信，先留着给人看
    const late = await take({ date: old, subject: "Old demo late" });
    await db.execute(sql`INSERT INTO sync_runs (id, kind, mode, status, started_at) VALUES ('00000000-0000-4000-8000-0000000000aa', 'mail_sync', 'manual', 'ok', now() - interval '1 day')`);
    await db.execute(sql`UPDATE source_records SET sync_run_id = '00000000-0000-4000-8000-0000000000aa' WHERE id = ${late}`);
    expect(await clearOldTitles(db)).toBe(0);
  });
});

describe("备份", () => {
  it("标记、记住的发件人、哪几天读过都带着走", async () => {
    const id = await take(DEAD);
    await markMails(db, { ids: [id], mark: "todo", note: "问客服" }, "u");
    await saveSender(db, { mailId: id, rule: "useless" }, "u");
    await db.execute(sql`INSERT INTO mail_coverage (mailbox_id, kind, from_at, to_at) VALUES ('box', 'window', now() - interval '3 days', now())`);
    const payload = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const mem = await createMemoryDb();
    try {
      await applyMigrations(mem.db);
      await importLedgerBackup(mem.db, payload);
      const [row] = await mailRowsById(mem.db, [id]);
      expect(row).toMatchObject({ mark: "todo", note: "问客服", rule: "useless" });
      expect((await mem.db.execute(sql`SELECT count(*)::int AS n FROM mail_coverage`)).rows).toEqual([{ n: 1 }]);
    } finally {
      await mem.client.close();
    }
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "mail.mark"))).length).toBe(1);
  });
});
