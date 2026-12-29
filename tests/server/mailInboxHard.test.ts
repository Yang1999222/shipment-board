/**
 * v3.15 「收到的邮件」容易出岔子的地方：连点两次、点的时候别处也在动这封信、撤销回到原样、
 * 标记和待办和核实队列对得上、记住发件人不漏买货的信。数据全是编的，imapflow 换成假的，不联网。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";

type FakeMail = { id: string; subject: string; body: string; date: Date; from: string };
/** during：邮箱正在读这封信的时候，看板这边发生的事 */
const fake = vi.hoisted(() => ({ mails: [] as unknown[], during: null as null | (() => Promise<unknown>) }));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { exists: 1, uidValidity: "1", uidNext: 1000 };
    on() {}
    async connect() {}
    async getMailboxLock() {
      return { release() {} };
    }
    async search(q: { header?: { "message-id"?: string } }) {
      return (fake.mails as FakeMail[]).flatMap((m, i) => (q.header && m.id !== q.header["message-id"] ? [] : [i + 1]));
    }
    async *fetch(uids: number[], q: { source?: boolean }) {
      for (const uid of uids) {
        const m = (fake.mails as FakeMail[])[uid - 1]!;
        const during = fake.during;
        fake.during = null;
        await during?.();
        const head = [`Message-ID: <${m.id}>`, `From: ${m.from}`, `Subject: ${m.subject}`, "Content-Type: text/plain; charset=utf-8", `Date: ${m.date.toUTCString()}`];
        yield { uid, envelope: { messageId: `<${m.id}>`, subject: m.subject }, ...(q.source ? { source: Buffer.from(`${head.join("\r\n")}\r\n\r\n${m.body}\r\n`) } : {}) };
      }
    }
    async logout() {}
    close() {}
  },
}));

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { orders, reviewItems } = await import("../../server/db/schema.ts");
const { resetMailLiveState } = await import("../../server/services/mailIngest/liveState.ts");
const { processSourceRecord } = await import("../../server/services/mailIngest/process.ts");
const { upsertSourceRecord } = await import("../../server/services/mailIngest/sourceStore.ts");
const { mailRowsById } = await import("../../server/services/mailInbox/list.ts");
const { markMails, undoMarks } = await import("../../server/services/mailInbox/marks.ts");
const { saveSender } = await import("../../server/services/mailInbox/senders.ts");
const { moveMail } = await import("../../server/services/mailIngest/move.ts");
const { mailIsUseful } = await import("../../server/services/mailIngest/useful.ts");
const { completeTask, listTasks, reopenTask } = await import("../../server/services/tasks.ts");
const { resolveForwarderFees, forwarderFees } = await import("../../server/services/forwarderFees.ts");
const { createOrder } = await import("../../server/services/orders.ts");

const SHOP = '"Amazon.co.uk" <auto-confirm@amazon.co.uk>';
let db: Awaited<ReturnType<typeof createMemoryDb>>["db"];
let client: PGlite;
let dir = "";
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "mail-hard-"));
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
  Object.assign(fake, { mails: [], during: null });
  await db.execute(sql`TRUNCATE source_records, mail_marks, mail_sender_rules, mail_coverage, review_items, tasks, orders, packages, audit_logs, sync_runs, mail_checkpoints, events CASCADE`);
});

const no = () => `202-${String(1000000 + ++seq)}-${String(2000000 + seq)}`;
const letter = (over: Partial<FakeMail> = {}): FakeMail => ({ id: `demo-${++seq}@example.com`, subject: `Demo weekly ${seq}`, body: `Demo newsletter ${seq}`, date: new Date(Date.now() - 3_600_000 - seq * 1000), from: "Demo Mall <news@mall.example>", ...over });
const confirm = (orderNo: string): Partial<FakeMail> => ({ from: SHOP, subject: `Your Amazon.co.uk order #${orderNo}`, body: `Order Confirmation\nOrder #${orderNo}\nAcme Tea Kettle\nQuantity: 1\nOrder Total: £49.00` });

/** 直接存一封，照收信的路处理 */
async function take(m: Partial<FakeMail> = {}) {
  const x = letter(m);
  const w = await upsertSourceRecord(db, { source: "qq_mail", externalId: x.id, receivedAt: x.date, subject: x.subject, rawText: x.body, sender: x.from });
  if (!w.inserted) throw new Error(w.reason);
  await processSourceRecord(db, w.record.id);
  return w.record.id;
}
/** 看着像广告的一封，看板没存正文；邮箱里的正文其实是 `body` */
async function hidden(body: string) {
  const m = letter({ subject: "Demo weekly news", from: SHOP });
  const id = await take({ ...m });
  fake.mails = [{ ...m, body }];
  return id;
}
const rowOf = async (id: string) => (await mailRowsById(db, [id]))[0]!;
const mug = async (orderNo?: string) => (await createOrder(db, { platform: "Amazon.co.uk", orderNo: orderNo ?? no(), items: [{ name: "Acme Mug", quantity: 1 }] })).order!.id;
const mark = async (id: string, input: { mark?: "todo" | "done" | "useless" | null; note?: string }) => {
  const r = await markMails(db, { ids: [id], ...input }, "u");
  if (!r.ok) throw new Error(r.message);
  return r;
};
const openReviews = () => db.select().from(reviewItems).where(eq(reviewItems.status, "open"));

const DEAD = { subject: "Your parcel has shipped", body: "Your parcel has shipped. Thank you for shopping.", from: "Acme Shop <hello@acme.example>" };
const ASK = { subject: "请补充清关资料", body: "转运单号：ZY9000001001", from: "MyUS <service@myus.com>" };

describe("标记、待办、核实队列对得上", () => {
  it("在队列里的信：改备注、去掉标记再撤销，不多出一条待办", async () => {
    const id = await take(ASK);
    await mark(id, { mark: "todo" });
    const noted = await mark(id, { note: "周五前" });
    await undoMarks(db, noted.undo, "u");
    expect(await listTasks(db)).toHaveLength(1);
    const cleared = await mark(id, { mark: null });
    await undoMarks(db, cleared.undo, "u");
    // 连点两次撤销
    await undoMarks(db, cleared.undo, "u");
    expect(await rowOf(id)).toMatchObject({ state: "review", mark: "todo" });
    expect(await listTasks(db)).toHaveLength(1);
  });

  it("待办勾完以后改备注、标已处理：恢复待办，信上也变回要处理", async () => {
    const id = await take(DEAD);
    await mark(id, { mark: "todo" });
    const [t] = await listTasks(db);
    await completeTask(db, t!.id);
    await mark(id, { note: "等回信" });
    expect((await rowOf(id)).mark).toBe("done");
    await reopenTask(db, t!.id);
    expect((await rowOf(id)).mark).toBe("todo");
    await mark(id, { mark: "done" });
    await reopenTask(db, t!.id);
    expect(await rowOf(id)).toMatchObject({ mark: "todo", note: "等回信" });
  });

  it("标了要处理的信，点有用进了队列：待办还是一条", async () => {
    const id = await take(DEAD);
    await mark(id, { mark: "todo", note: "问客服" });
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: true, state: "review" });
    expect(await listTasks(db)).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ mark: "todo", note: "问客服" });
    // 那一条就是队列里的：收了它，信也跟着变
    await mark(id, { mark: "done" });
    expect(await listTasks(db)).toHaveLength(0);
    expect(await openReviews()).toHaveLength(0);
  });

  it("队列里的信标了已处理，以后还能选是哪一单", async () => {
    const id = await take(ASK);
    await mark(id, { mark: "done" });
    expect(await rowOf(id)).toMatchObject({ state: "known", orders: [], can: { move: true } });
    const to = await mug();
    expect(await moveMail(db, id, to, "u")).toMatchObject({ ok: true });
    expect((await rowOf(id)).orders.map((o) => o.id)).toEqual([to]);
  });
});

describe("撤销", () => {
  it("收起以后又重新读过的，撤销不会在队列里多放一条", async () => {
    const id = await take(ASK);
    const { undo } = await mark(id, { mark: "useless" });
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: true, state: "review" });
    expect(await undoMarks(db, undo, "u")).toMatchObject({ ok: true });
    expect(await openReviews()).toHaveLength(1);
    expect(await listTasks(db)).toHaveLength(1);
  });

  it("收起以后改归到别的单的，撤销不会把它放回队列", async () => {
    const id = await take(ASK);
    const { undo } = await mark(id, { mark: "useless" });
    const to = await mug();
    expect(await moveMail(db, id, to, "u")).toMatchObject({ ok: true });
    expect(await undoMarks(db, undo, "u")).toMatchObject({ ok: true });
    expect(await rowOf(id)).toMatchObject({ state: "known", mark: null, orders: [{ id: to }] });
    expect(await listTasks(db)).toHaveLength(0);
  });
});

describe("回邮箱读的时候，别处也在动这封信", () => {
  it("连点两次有用：只认一次，还记得单子是照它建的", async () => {
    const a = no();
    const id = await hidden(confirm(a).body!);
    const both = await Promise.all([mailIsUseful(db, id, "u"), mailIsUseful(db, id, "u")]);
    expect(both).toMatchObject([{ ok: true, state: "known" }, { ok: true, state: "known" }]);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect((await rowOf(id)).why).toBe("照这封信建的单");
  });

  it("正读着，人已经选好是哪一单：照人选的，不再改归", async () => {
    const id = await hidden(confirm(no()).body!);
    const to = await mug();
    fake.during = () => moveMail(db, id, to, "u");
    await mailIsUseful(db, id, "u");
    expect(await rowOf(id)).toMatchObject({ moved: true, orders: [{ id: to }] });
    expect(await db.select().from(orders)).toHaveLength(1);
  });
});

describe("读过一遍的记号不丢", () => {
  it("转运费点过「不用记」的信，点有用重读以后不再问", async () => {
    const o = (await createOrder(db, { platform: "Amazon.co.uk", orderNo: no(), items: [{ name: "Acme Mug", quantity: 1 }], package: { trackingNo: "TBA9001002001", carrier: "DEMO" } })).order!;
    expect(o.id).toBeTruthy();
    const id = await take({ from: "Buy&Ship <notify@buyandship.example>", subject: "付款通知", body: "运单号 TBA9001002001\n计费重量 1.2 kg\n应付金额 CNY 85\n信用卡还款提醒" });
    expect((await rowOf(id)).state).toBe("payment");
    expect((await forwarderFees(db)).map((f) => f.mailId)).toEqual([id]);
    expect(await resolveForwarderFees(db, { skip: [id] })).toMatchObject({ ok: true });
    expect(await mailIsUseful(db, id, "u")).toMatchObject({ ok: true });
    expect(await forwarderFees(db)).toEqual([]);
  });
});

describe("记成没用的发件人", () => {
  it("还有写着单号的信在队列里等着：先不让整个当没用", async () => {
    vi.stubEnv("MAIL_TRUSTED_SENDERS", "amazon.co.uk");
    const from = "Acme Shop <hello@acme.example>";
    const promo = await take({ from });
    const buy = await take({ from, subject: "Your order ACME-900100200 has shipped", body: "Order number: ACME-900100200\nAcme Lamp\nCarrier: DHL\nTracking number: JD014600009876543210" });
    expect((await rowOf(buy)).state).toBe("review");
    expect(await saveSender(db, { mailId: promo, rule: "useless" }, "u")).toMatchObject({ ok: false, message: expect.stringContaining("核实队列") });
    // 看完了，就能记
    await mark(buy, { mark: "useless" });
    expect(await saveSender(db, { mailId: promo, rule: "useless" }, "u")).toMatchObject({ ok: true });
  });
});

