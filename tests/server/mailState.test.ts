/** v2.20.0 邮件接入状态：拉取进度、停止拉取、拉取范围、仅未读、登录失败后暂停自动拉取。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { sourceRecords, syncRuns } from "../../server/db/schema.ts";
import { deriveMailCardState, resetMailCountCache, syncMailInbox } from "../../server/services/mailIngest.ts";
import { mailErrorKind, resetMailLiveState } from "../../server/services/mailIngest/liveState.ts";
import { call } from "./googleFake.ts";

type FakeMail = { uid: number; seen: boolean; date: Date; subject: string };

const box = vi.hoisted(() => ({
  mails: [] as { uid: number; seen: boolean; date: Date; subject: string }[],
  fail: null as null | { message: string; authenticationFailed?: boolean; code?: string },
  onFetch: null as null | ((n: number) => void | Promise<void>),
  fetchCalls: 0,
  searches: [] as Record<string, unknown>[],
  connects: 0,
}));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox: { exists: number; uidValidity: string; uidNext: number } | null = null;
    on() {}
    async connect() {
      box.connects += 1;
      if (box.fail) throw Object.assign(new Error(box.fail.message), box.fail);
      const max = box.mails.reduce((m, x) => Math.max(m, x.uid), 0);
      this.mailbox = { exists: box.mails.length, uidValidity: "7", uidNext: max + 1 };
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async search(q: { all?: boolean; uid?: string; since?: Date; before?: Date; seen?: boolean }) {
      box.searches.push(q);
      return box.mails
        .filter((m) => (q.uid ? m.uid >= Number(q.uid.split(":")[0]) : true))
        .filter((m) => (q.since ? m.date >= q.since : true))
        .filter((m) => (q.before ? m.date < q.before : true))
        .filter((m) => (q.seen === false ? !m.seen : true))
        .map((m) => m.uid);
    }
    async *fetch(uids: number[]) {
      box.fetchCalls += 1;
      await box.onFetch?.(box.fetchCalls);
      for (const uid of uids) {
        const m = box.mails.find((x) => x.uid === uid)!;
        const raw = `Message-ID: <demo-${uid}@example.com>\r\nSubject: ${m.subject}\r\nDate: ${m.date.toUTCString()}\r\n\r\nDemo newsletter ${uid}\r\n`;
        yield { uid, source: Buffer.from(raw) };
      }
    }
    async logout() {}
    close() {}
  },
}));

const DAY = 86_400_000;
let nextUid = 1;
function addMails(n: number, over: Partial<FakeMail> = {}) {
  for (let i = 0; i < n; i++) {
    const uid = nextUid++;
    box.mails.push({ uid, seen: false, date: new Date(), subject: `Demo weekly ${uid}`, ...over });
  }
}

describe("邮件接入状态 · 小工具", () => {
  it("tells the error kinds apart", () => {
    expect(mailErrorKind("登录失败：邮箱或授权码不对")).toBe("auth");
    expect(mailErrorKind("连不上邮件服务器（超时或被拒绝）")).toBe("network");
    expect(mailErrorKind("找不到邮件服务器，请检查")).toBe("network");
    expect(mailErrorKind("还没设置邮箱：在 .env 填")).toBe("config");
    expect(mailErrorKind("已手动停止，剩下的邮件下次拉取")).toBe("stopped");
    expect(mailErrorKind("连接失败：boom")).toBe("other");
    expect(mailErrorKind(null)).toBeNull();
  });

  it("picks the card state", () => {
    const s = (configured: boolean, running: boolean, lastRun: Parameters<typeof deriveMailCardState>[0]["lastRun"]) =>
      deriveMailCardState({ configured, running, lastRun });
    expect(s(false, false, null)).toBe("not_configured");
    expect(s(true, false, null)).toBe("idle");
    expect(s(true, true, { status: "failed", errorKind: "auth" })).toBe("running");
    expect(s(true, false, { status: "failed", errorKind: "auth" })).toBe("auth_failed");
    expect(s(true, false, { status: "failed", errorKind: "network" })).toBe("failed");
    expect(s(true, false, { status: "partial", errorKind: "stopped" })).toBe("ok");
    expect(s(true, false, { status: "failed", errorKind: "config" })).toBe("idle");
  });
});

describe("邮件接入状态", () => {
  let db: AppDb;
  let client: PGlite;
  const saved = { ...process.env };

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    delete process.env.MAIL_PROVIDER;
    delete process.env.MAIL_USER;
    delete process.env.MAIL_AUTH_CODE;
    delete process.env.MAIL_IMAP_HOST;
    process.env.API_RATE_MAX_MAIL_SYNC = "1000";
    resetMailLiveState();
  });
  afterAll(async () => {
    process.env = saved;
    resetMailLiveState();
    await client.close();
  });
  beforeEach(() => {
    box.onFetch = null;
    box.fail = null;
    box.fetchCalls = 0;
  });

  const configure = () => {
    process.env.MAIL_PROVIDER = "qq";
    process.env.MAIL_USER = "demo@example.com";
    process.env.MAIL_AUTH_CODE = "demo-secret-code";
  };
  const state = async () => (await call(db, "GET", "/api/mail/state")).json as any; // eslint-disable-line @typescript-eslint/no-explicit-any

  it("shows 未连接 until the mailbox is set in .env", async () => {
    const s = await state();
    expect(s.state).toBe("not_configured");
    expect(s.running).toBeNull();
    expect(s.lastSuccess).toBeNull();
    configure();
    expect((await state()).state).toBe("idle");
  });

  it("reports progress while pulling, then the result", async () => {
    addMails(25);
    const seen: { state: string; done: number; total: number | null }[] = [];
    box.onFetch = async () => {
      const s = await state();
      seen.push({ state: s.state, done: s.running?.done, total: s.running?.total });
    };
    const r = (await call(db, "POST", "/api/mail/sync", {})).json as { ok: boolean; fetched: number; inserted: number; recognized: number; review: number };
    expect(r).toMatchObject({ ok: true, fetched: 25, inserted: 25 });
    expect(seen).toEqual([
      { state: "running", done: 0, total: 25 },
      { state: "running", done: 10, total: 25 },
      { state: "running", done: 20, total: 25 },
    ]);
    const s = await state();
    expect(s.state).toBe("ok");
    expect(s.running).toBeNull();
    expect(s.lastSuccess).toMatchObject({ fetched: 25, inserted: 25 });
    expect(typeof s.lastSuccess.recognized).toBe("number");
    expect(typeof s.lastSuccess.review).toBe("number");
  });

  it("stops after the batch it is reading, and the next pull takes the rest", async () => {
    addMails(30);
    let stop: { stopping: boolean } | null = null;
    box.onFetch = async (n) => {
      if (n === 1) stop = (await call(db, "POST", "/api/mail/sync/stop")).json as { stopping: boolean };
    };
    const r = await syncMailInbox(db, { mode: "manual" });
    expect(stop).toMatchObject({ stopping: true });
    expect(r).toMatchObject({ ok: true, fetched: 10, inserted: 10, stopped: true, runStatus: "partial" });
    const s = await state();
    expect(s.state).toBe("ok");
    expect(s.lastRun.errorKind).toBe("stopped");
    expect((await call(db, "POST", "/api/mail/sync/stop")).json).toMatchObject({ stopping: false });
    const rest = await syncMailInbox(db, { mode: "manual" });
    expect(rest).toMatchObject({ ok: true, fetched: 20, inserted: 20 });
  });

  it("can take only unread mails", async () => {
    addMails(2, { seen: true });
    addMails(1);
    const r = (await call(db, "POST", "/api/mail/sync", { unreadOnly: true })).json;
    expect(r).toMatchObject({ ok: true, fetched: 1, inserted: 1 });
  });

  it("re-reads the last 7 days without adding duplicates", async () => {
    addMails(3, { date: new Date(Date.now() - 20 * DAY) });
    const r7 = (await call(db, "POST", "/api/mail/sync", { range: "7d" })).json;
    // 58 mails dated today; the 2 read ones were skipped before, so they are new now.
    expect(r7).toMatchObject({ ok: true, fetched: 58, inserted: 2, duplicates: 56 });
    const r30 = (await call(db, "POST", "/api/mail/sync", { range: "30d" })).json;
    expect(r30).toMatchObject({ ok: true, fetched: 61, inserted: 3, duplicates: 58 });
    // An unknown range falls back to 「自上次拉取以来」. 7 / 30 天 left that place where it was,
    // so the 3 older mails come again here and are recognised as already in.
    const again = (await call(db, "POST", "/api/mail/sync", { range: "all" })).json;
    expect(again).toMatchObject({ ok: true, fetched: 3, inserted: 0, duplicates: 3 });
  });

  it("pulls a chosen window to the minute, and leaves 自上次拉取以来 where it was (v2.34.0)", async () => {
    const at = (local: string) => new Date(Date.parse(`${local}:00+08:00`));
    addMails(1, { date: at("2025-11-03T07:59"), subject: "Demo 11-03 early" });
    addMails(1, { date: at("2025-11-03T08:00"), subject: "Demo 11-03 08:00" });
    addMails(1, { date: at("2025-11-05T21:00"), subject: "Demo 11-05" });
    addMails(1, { date: at("2025-11-06T00:30"), subject: "Demo 11-06" });
    const before = (await call(db, "POST", "/api/mail/sync", {})).json;
    expect(before).toMatchObject({ ok: true });
    // New mails after the checkpoint must still come with the next 自上次拉取以来.
    addMails(2);
    const r = (
      await call(db, "POST", "/api/mail/sync", { range: "window", from: "2025-11-03T08:00", to: "2025-11-05T23:59" })
    ).json as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, fetchMode: "range", fetched: 2, duplicates: 2, outside: 2 });
    const next = (await call(db, "POST", "/api/mail/sync", {})).json;
    expect(next).toMatchObject({ ok: true, fetched: 2, inserted: 2 });
  });

  it("refuses a window over 90 days or in the future", async () => {
    const long = await call(db, "POST", "/api/mail/sync", { range: "window", from: "2020-01-01T00:00", to: "2020-06-30T23:59" });
    expect(long.status).toBe(400);
    expect(long.json).toMatchObject({ ok: false, reason: "too_long" });
    expect((long.json as { message: string }).message).toContain("超过 90 天上限");
    const future = await call(db, "POST", "/api/mail/sync", { range: "window", from: "2099-01-01T00:00", to: "2099-01-02T23:59" });
    expect(future.status).toBe(400);
    expect(future.json).toMatchObject({ reason: "future" });
    const missing = await call(db, "POST", "/api/mail/sync", { range: "window" });
    expect(missing.status).toBe(400);
    expect((await syncMailInbox(db, { range: "window", window: { from: "x", to: "y" } })).ok).toBe(false);
  });

  it("estimates how many mails a window holds, and caches it a minute", async () => {
    resetMailCountCache();
    const at = (local: string) => new Date(Date.parse(`${local}:00+08:00`));
    addMails(3, { date: at("2026-10-10T12:00"), seen: true });
    addMails(1, { date: at("2026-10-11T12:00") });
    const c0 = box.connects;
    const w = { from: "2026-10-10T00:00", to: "2026-10-11T23:59" };
    expect((await call(db, "POST", "/api/mail/count", w)).json).toMatchObject({ ok: true, count: 4, cached: false });
    expect((await call(db, "POST", "/api/mail/count", w)).json).toMatchObject({ ok: true, count: 4, cached: true });
    expect(box.connects).toBe(c0 + 1);
    expect((await call(db, "POST", "/api/mail/count", { ...w, unreadOnly: true })).json).toMatchObject({ ok: true, count: 1 });
    expect((await call(db, "POST", "/api/mail/count", { from: "2020-01-01T00:00", to: "2020-12-31T23:59" })).json).toMatchObject({
      ok: false,
    });
    expect((await call(db, "POST", "/api/mail/count", {})).status).toBe(400);
    box.fail = { message: "Invalid credentials demo-secret-code", authenticationFailed: true };
    const bad = (await call(db, "POST", "/api/mail/count", { from: "2026-10-01T00:00", to: "2026-10-02T23:59" })).json as {
      ok: boolean;
      message: string;
    };
    expect(bad.ok).toBe(false);
    expect(bad.message).not.toContain("demo-secret-code");
    box.fail = null;
    // Take them in, so later tests start from an empty backlog.
    expect(await syncMailInbox(db, { mode: "manual" })).toMatchObject({ ok: true, fetched: 4 });
  });

  it("marks the days that brought forwarder mail", async () => {
    const r = (await call(db, "GET", "/api/mail/days?from=2025-11-01&to=2025-11-30")).json as { ok: boolean; days: Record<string, number> };
    expect(r.ok).toBe(true);
    // 11-03 (two mails); 11-05 and 11-06 one each, unless filed as unrelated.
    expect(Object.keys(r.days).every((d) => d >= "2025-11-01" && d <= "2025-11-30")).toBe(true);
    const all = await db.select().from(sourceRecords);
    const nov = all.filter((x) => {
      const day = new Date(new Date(x.receivedAt).getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
      return day.startsWith("2025-11") && x.processStatus !== "ignored";
    });
    expect(Object.values(r.days).reduce((a, b) => a + b, 0)).toBe(nov.length);
    await db.update(sourceRecords).set({ processStatus: "processed" });
    const again = (await call(db, "GET", "/api/mail/days?from=2025-11-01&to=2025-11-30")).json as { days: Record<string, number> };
    expect(again.days).toEqual({ "2025-11-03": 2, "2025-11-05": 1, "2025-11-06": 1 });
    expect((await call(db, "GET", "/api/mail/days?from=2025-01-01&to=2025-12-31")).json).toEqual({ ok: true, days: {} });
    expect((await call(db, "GET", "/api/mail/days?from=bad&to=2026-12-31")).json).toEqual({ ok: true, days: {} });
  });

  it("pauses scheduled pulls after the mailbox refuses the login, until a manual pull works", async () => {
    box.fail = { message: "Invalid credentials (Failure) demo-secret-code", authenticationFailed: true };
    const r = await call(db, "POST", "/api/mail/sync", {});
    expect(r.status).toBe(503);
    const msg = (r.json as { message: string }).message;
    expect(msg.startsWith("登录失败")).toBe(true);
    expect(msg).not.toContain("demo-secret-code");
    let s = await state();
    expect(s.state).toBe("auth_failed");
    expect(s.autoPaused).not.toBeNull();
    expect(s.lastRun.error).not.toContain("demo-secret-code");
    expect(s.lastSuccess).not.toBeNull();

    const before = (await db.select().from(syncRuns).where(eq(syncRuns.kind, "mail_sync"))).length;
    const daily = await syncMailInbox(db, { mode: "daily" });
    expect(daily).toMatchObject({ ok: false, paused: true });
    expect((await db.select().from(syncRuns).where(eq(syncRuns.kind, "mail_sync"))).length).toBe(before);

    box.fail = null;
    addMails(1);
    const manual = await syncMailInbox(db, { mode: "manual" });
    expect(manual).toMatchObject({ ok: true, fetched: 1 });
    s = await state();
    expect(s.state).toBe("ok");
    expect(s.autoPaused).toBeNull();
    expect((await syncMailInbox(db, { mode: "daily" })).ok).toBe(true);
  });

  it("shows 连接失败 with the reason when the server cannot be reached", async () => {
    box.fail = { message: "connect ETIMEDOUT imap.qq.com:993", code: "ETIMEDOUT" };
    const r = await syncMailInbox(db, { mode: "daily" });
    expect(r.ok).toBe(false);
    const s = await state();
    expect(s.state).toBe("failed");
    expect(s.lastRun.errorKind).toBe("network");
    expect(s.lastRun.error).toContain("ETIMEDOUT");
    expect(s.autoPaused).toBeNull();
  });
});

describe("坏编码的邮件", () => {
  it("drops NUL bytes instead of failing the pull", async () => {
    const { upsertSourceRecord, stripNul } = await import("../../server/services/mailIngest/sourceStore.ts");
    expect(stripNul("a\u0000b")).toBe("ab");
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    const r = await upsertSourceRecord(mem.db, {
      source: "qq_mail",
      externalId: "demo-nul@example.com",
      receivedAt: new Date(),
      subject: "已发货：Acme\u0000 Weekly",
      rawText: "Demo \u0000 text",
    });
    expect(r.inserted).toBe(true);
    if (r.inserted) {
      expect(r.record.subject).toBe("已发货：Acme Weekly");
      expect(r.record.rawText).toBe("Demo  text");
    }
    await mem.client.close();
  });
});

describe("登录后出错", () => {
  it("says 拉取失败, not 连接失败, when saving mail breaks after login", async () => {
    const { mailErrorKind: kind } = await import("../../server/services/mailIngest/liveState.ts");
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    process.env.MAIL_PROVIDER = "qq";
    process.env.MAIL_USER = "demo@example.com";
    process.env.MAIL_AUTH_CODE = "demo-secret-code";
    box.fail = null;
    box.onFetch = () => {
      throw new Error("disk full");
    };
    const r = await syncMailInbox(mem.db, { mode: "manual" });
    box.onFetch = null;
    expect(r.ok).toBe(false);
    const msg = (r as { message: string }).message;
    expect(msg).toBe("拉取失败：disk full");
    expect(kind(msg)).toBe("other");
    await mem.client.close();
  });
});
