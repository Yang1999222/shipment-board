/**
 * v3.4.0 接好几个邮箱：各自登录、各自记读到哪、各自暂停和报错；同一封信、同一个订单
 * 只记一次；停用的不读；旧设置变成第一个，退回旧版本还能用；授权码和完整地址不外露。
 * 全部用编造的邮箱和邮件，imapflow 换成假的，不联网。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";

type FakeMail = { uid: number; id: string | null; subject: string; body: string; date?: Date | null; from?: string };
type FakeBox = { pass: string; mails: FakeMail[]; down?: boolean; validity?: string };

const fake = vi.hoisted(() => ({
  boxes: new Map<string, unknown>(),
  /** 登录顺序，和同一时间开着几个连接 */
  logins: [] as string[],
  open: 0,
  maxOpen: 0,
  onLogin: null as null | ((user: string) => void | Promise<void>),
  onFetch: null as null | ((user: string, uid: number) => void | Promise<void>),
  /** 每次登录发出去的内容 */
  sent: [] as { user: string; pass: string; host: string }[],
}));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox: { exists: number; uidValidity: string; uidNext: number } | null = null;
    user: string;
    pass: string;
    host: string;
    constructor(o: { host: string; auth: { user: string; pass: string } }) {
      this.host = o.host;
      this.user = o.auth.user;
      this.pass = o.auth.pass;
    }
    get box() {
      return fake.boxes.get(this.user) as FakeBox | undefined;
    }
    on() {}
    async connect() {
      fake.logins.push(this.user);
      fake.sent.push({ user: this.user, pass: this.pass, host: this.host });
      await fake.onLogin?.(this.user);
      if (this.box?.down) throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
      if (!this.box || this.box.pass !== this.pass) {
        throw Object.assign(new Error("Command failed"), {
          authenticationFailed: true,
          responseText: `Invalid credentials for ${this.user} using ${this.pass}`,
        });
      }
      fake.open += 1;
      fake.maxOpen = Math.max(fake.maxOpen, fake.open);
      this.mailbox = { exists: this.box.mails.length, uidValidity: this.box.validity ?? "1", uidNext: 1000 };
    }
    async mailboxOpen() {
      return this.mailbox;
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async search(q: { uid?: string; since?: Date; before?: Date }) {
      return this.box!.mails
        .filter((m) => (q.uid ? m.uid >= Number(q.uid.split(":")[0]) : true))
        .filter((m) => (q.since ? (m.date ?? new Date()) >= q.since : true))
        .filter((m) => (q.before ? (m.date ?? new Date()) < q.before : true))
        .map((m) => m.uid);
    }
    async *fetch(uids: number[]) {
      for (const uid of uids) {
        await fake.onFetch?.(this.user, uid);
        const m = this.box!.mails.find((x) => x.uid === uid)!;
        const head = [
          m.id ? `Message-ID: <${m.id}>` : "",
          `From: ${m.from ?? "Acme Shop <shop@example.com>"}`,
          `Subject: ${m.subject}`,
          "Content-Type: text/plain; charset=utf-8",
          m.date ? `Date: ${m.date.toUTCString()}` : "",
        ].filter(Boolean);
        yield { uid, source: Buffer.from(`${head.join("\r\n")}\r\n\r\n${m.body}\r\n`) };
      }
    }
    async logout() {
      fake.open -= 1;
    }
    close() {}
  },
}));

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { auditLogs, deferredInbounds, orders, sourceRecords, syncRuns } = await import("../../server/db/schema.ts");
const { mailAccounts, readAppSettings, saveTrackPollMinutes } = await import("../../server/services/appSettings.ts");
const { mailAccountLabels, mailPublicStatus } = await import("../../server/services/mailIngest/config.ts");
const { resetMailLiveState } = await import("../../server/services/mailIngest/liveState.ts");
const { resetMailCountCache, syncMailInbox, testMailLogin } = await import("../../server/services/mailIngest/imapSync.ts");
const { flushDeferredInbounds, enqueueDeferredInbound } = await import("../../server/services/deferredInbounds.ts");
const { runDailySync } = await import("../../server/services/dailySync.ts");
const { mailSample } = await import("../../server/services/mailSample.ts");
const { seal } = await import("../../server/services/secretBox.ts");
const { resetRateLimits } = await import("../../server/rateLimit.ts");
const { call } = await import("./googleFake.ts");

const A = "alice.demo@qq.com";
const B = "bruno.demo@gmail.com";
const C = "carla.demo@yahoo.co.jp";
const PASS = { [A]: "CODEAAAA-7f3k9q", [B]: "CODEBBBB-2m8x4z", [C]: "CODECCCC-5t1w6y" } as Record<string, string>;
const DAY = 86_400_000;

const boxOf = (user: string) => fake.boxes.get(user) as FakeBox;
let seq = 0;
const mail = (uid: number, over: Partial<FakeMail> = {}): FakeMail => ({
  uid,
  id: `demo-${++seq}@example.com`,
  subject: `Demo weekly ${seq}`,
  body: `Demo newsletter ${seq}`,
  date: new Date(Date.now() - 3_600_000 - seq * 1000),
  ...over,
});
/** 编造的亚马逊下单邮件 */
const amazonOrder = (uid: number, orderNo: string, over: Partial<FakeMail> = {}) =>
  mail(uid, {
    from: '"Amazon.co.uk" <auto-confirm@amazon.co.uk>',
    subject: `Your Amazon.co.uk order #${orderNo}`,
    body: `Order Confirmation\nOrder #${orderNo}\nAcme Tea Kettle\nQuantity: 1\nOrder Total: £49.00`,
    ...over,
  });

let db: Awaited<ReturnType<typeof createMemoryDb>>["db"];
let client: PGlite;
let dir = "";
let file = "";

beforeAll(async () => {
  const mem = await createMemoryDb();
  db = mem.db;
  client = mem.client;
  await applyMigrations(db);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "wuliu-mailboxes-"));
  file = join(dir, "app-settings.json");
  vi.stubEnv("APP_SETTINGS_PATH", file);
  vi.stubEnv("SECRET_KEY_PATH", "");
  vi.stubEnv("MAIL_ALLOW_PRIVATE_HOST", "1");
  for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE", "MAIL_IMAP_HOST", "MAIL_IMAP_PORT"]) vi.stubEnv(k, "");
  fake.boxes.clear();
  for (const u of [A, B, C]) fake.boxes.set(u, { pass: PASS[u], mails: [] } satisfies FakeBox);
  fake.logins = [];
  fake.open = 0;
  fake.maxOpen = 0;
  fake.onLogin = null;
  fake.onFetch = null;
  fake.sent = [];
  resetMailLiveState();
  resetMailCountCache();
  resetRateLimits();
  await client.exec("TRUNCATE source_records, sync_runs, audit_logs, mail_checkpoints, deferred_inbounds, orders CASCADE");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const PROVIDER: Record<string, string> = { [A]: "qq", [B]: "gmail", [C]: "yahoo-jp" };
const add = async (user: string, over: Record<string, unknown> = {}) => {
  const r = await call(db, "PUT", "/api/settings/mail", { provider: PROVIDER[user] ?? "qq", user, authCode: PASS[user], ...over });
  expect(r.json).toMatchObject({ ok: true });
  return r.json.savedId as string;
};
const settings = async () => (await call(db, "GET", "/api/settings/mail")).json;
const state = async () => (await call(db, "GET", "/api/mail/state")).json;

const pause = () => {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
};
/** 两个保存请求都走到登录那一步，再一起放行 */
async function atOnce(...bodies: object[]) {
  const gate = pause();
  fake.onLogin = () => gate.wait;
  const from = fake.logins.length;
  const all = bodies.map((b) => call(db, "PUT", "/api/settings/mail", b));
  await vi.waitFor(() => expect(fake.logins).toHaveLength(from + bodies.length));
  gate.open();
  fake.onLogin = null;
  return Promise.all(all);
}

describe("设置：加、改、停用、删除", () => {
  it("adds several mailboxes; saving the same address again edits it instead of adding a copy", async () => {
    const a = await add(A);
    const b = await add(B);
    await add(C);
    expect((await settings()).mailboxes.map((m: { user: string }) => m.user)).toEqual([A, B, C]);
    expect(mailPublicStatus()).toMatchObject({ configured: true, active: 3 });

    expect(await add(A)).toBe(a);
    expect((await settings()).mailboxes).toHaveLength(3);

    // 把 b 改成 a 的地址：不行
    const dup = await call(db, "PUT", "/api/settings/mail", { id: b, provider: "qq", user: A.toUpperCase(), authCode: PASS[A] });
    expect(dup).toMatchObject({ status: 409, json: { code: "duplicate" } });
    expect((await call(db, "PUT", "/api/settings/mail", { id: "nope", provider: "qq", user: "x@qq.com", authCode: "whatever" })).status).toBe(404);
  });

  it("stops at the limit", async () => {
    for (let i = 0; i < 10; i++) {
      const user = `demo${i}x@example.com`;
      fake.boxes.set(user, { pass: "SAMECODE-1", mails: [] } satisfies FakeBox);
      resetRateLimits();
      await add(user, { provider: "custom", host: "imap.example.com", authCode: "SAMECODE-1" });
    }
    resetRateLimits();
    const more = await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: A, authCode: PASS[A] });
    expect(more).toMatchObject({ status: 400, json: { code: "too_many" } });
  });

  it("two pages adding at the same time: no second copy, and never over the limit", async () => {
    const twins = await atOnce({ provider: "qq", user: A, authCode: PASS[A] }, { provider: "qq", user: A, authCode: PASS[A] });
    expect(twins.map((r) => r.json.ok)).toEqual([true, true]);
    expect((await settings()).mailboxes).toHaveLength(1);

    for (let i = 0; i < 8; i++) {
      await add(`demo${i}x@example.com`, { provider: "custom", host: "imap.example.com", authCode: "SAMECODE-1", skipTest: true });
    }
    resetRateLimits();
    const last = await atOnce({ provider: "gmail", user: B, authCode: PASS[B] }, { provider: "yahoo-jp", user: C, authCode: PASS[C] });
    expect(last.map((r) => r.json.code ?? "ok").sort()).toEqual(["ok", "too_many"]);
    expect((await settings()).mailboxes).toHaveLength(10);
  });

  it("two pages changing one mailbox: the code saved is the one that logged in, never mixed with another server", async () => {
    const user = "eve.demo@example.com";
    const old = { provider: "custom", user, host: "imap.old.example.com" };
    fake.boxes.set(user, { pass: "OLD-CODE-1", mails: [] } satisfies FakeBox);
    const id = await add(user, { ...old, authCode: "OLD-CODE-1" });
    const gate = pause();
    fake.onLogin = () => gate.wait;
    const slow = call(db, "PUT", "/api/settings/mail", { id, ...old });
    await vi.waitFor(() => expect(fake.logins).toHaveLength(2));
    await call(db, "PUT", "/api/settings/mail", { ...old, id, host: "imap.new.example.com", authCode: "NEW-CODE-2", skipTest: true });
    gate.open();
    expect((await slow).json.ok).toBe(true);
    fake.onLogin = null;
    fake.sent = [];
    expect(await syncMailInbox(db)).toMatchObject({ ok: true });
    expect(fake.sent).toEqual([{ user, pass: "OLD-CODE-1", host: "imap.old.example.com" }]);
  });

  it("clears, stops and removes one without touching the others", async () => {
    const a = await add(A);
    const b = await add(B);
    const cleared = await call(db, "DELETE", `/api/settings/mail/auth?id=${b}`);
    expect(cleared.json.mailboxes.map((m: { hasAuthCode: boolean }) => m.hasAuthCode)).toEqual([true, false]);
    expect((await state()).mailboxes.map((m: { state: string }) => m.state)).toEqual(["idle", "no_auth"]);

    const off = await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: false });
    expect(off.json.mailboxes[0]).toMatchObject({ enabled: false, hasAuthCode: true });
    expect(mailPublicStatus()).toMatchObject({ configured: false, active: 0 });
    expect((await call(db, "PUT", "/api/settings/mail/enabled", { id: a })).status).toBe(400);
    expect((await call(db, "PUT", "/api/settings/mail/enabled", { id: "nope", enabled: true })).status).toBe(404);
    await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: true });

    const removed = await call(db, "DELETE", `/api/settings/mail?id=${b}`);
    expect(removed.json.mailboxes.map((m: { id: string }) => m.id)).toEqual([a]);
    expect((await call(db, "DELETE", `/api/settings/mail?id=${b}`)).status).toBe(404);
  });

  it("Outlook cannot be saved: says why, and never logs in", async () => {
    const r = await call(db, "PUT", "/api/settings/mail", { provider: "outlook", user: "demo@outlook.com", authCode: "ABCDEFGH" });
    expect(r).toMatchObject({ status: 400, json: { code: "provider_unsupported" } });
    expect(r.json.message).toContain("微软");
    expect(fake.logins).toEqual([]);
  });

  it("an Outlook mailbox saved by an older version is kept and still tried; the failure says why", async () => {
    const user = "old.demo@outlook.com";
    writeFileSync(file, JSON.stringify({ mailbox: { provider: "outlook", user, host: "outlook.office365.com", port: 993, auth: seal("OLDCODE-1", join(dir, "secret.key")), verifiedAt: null, savedAt: "2026-12-01T00:00:00.000Z" } }));
    const r = await syncMailInbox(db);
    expect(fake.logins).toEqual([user]);
    expect(r.message).toMatch(/登录失败.*OAuth2.*重定向/);
    expect((await settings()).mailboxes).toMatchObject([{ provider: "outlook", hasAuthCode: true }]);
    fake.boxes.set(user, { pass: "NEWCODE-1", mails: [] } satisfies FakeBox);
    expect((await call(db, "PUT", "/api/settings/mail", { id: "main", provider: "outlook", user, authCode: "NEWCODE-1" })).json).toMatchObject({ ok: true });
  });

  it("iCloud: the part before @ is tried once, only when the login is refused", async () => {
    const user = "ivy.demo@icloud.com";
    const test = (body: object) => call(db, "POST", "/api/settings/mail/test", body);
    const cloud = { provider: "icloud", user, authCode: "APPLE-CODE-1" };
    fake.boxes.set("ivy.demo", { pass: "APPLE-CODE-1", mails: [] } satisfies FakeBox);
    expect((await test(cloud)).json).toMatchObject({ ok: true });
    expect(fake.logins).toEqual([user, "ivy.demo"]);

    // 两次都被拒：不再试，授权码和地址都不露
    fake.logins = [];
    const bad = await test({ ...cloud, authCode: "APPLE-WRONG-2" });
    expect(bad.json.message).toMatch(/^登录失败.*App 专用密码/);
    expect(bad.text).not.toMatch(/APPLE-WRONG-2|ivy\.demo/);
    expect(fake.logins).toHaveLength(2);

    // 服务器把登录内容原样（base64）送回来，也不露
    const { explainMailError } = await import("../../server/services/mailIngest/imapSync.ts");
    const echoed = Buffer.from("\0ivy.demo\0APPLE-WRONG-2").toString("base64");
    expect(explainMailError({ authenticationFailed: true, responseText: `bad ${echoed}` }, "APPLE-WRONG-2", user, "imap.mail.me.com")).not.toContain(echoed);

    // 连不上：不重试；完整地址能登：只登一次
    fake.boxes.set(user, { pass: "APPLE-CODE-1", mails: [], down: true } satisfies FakeBox);
    fake.logins = [];
    expect((await test(cloud)).json.ok).toBe(false);
    boxOf(user).down = false;
    expect((await test(cloud)).json.ok).toBe(true);
    expect(fake.logins).toEqual([user, user]);

    // 别家不试
    fake.logins = [];
    const qq = await test({ provider: "qq", user: A, authCode: "NOPE-1" });
    expect(fake.logins).toEqual([A]);
    expect(qq.json.message).toContain("改了 QQ 密码，授权码会失效");
  });

  it("a saved code is only reused for the same address, server and port", async () => {
    await add(A);
    await add(B);
    const t = (body: object) => call(db, "POST", "/api/settings/mail/test", body);
    expect((await t({ provider: "gmail", user: B })).json).toMatchObject({ ok: true });
    // 别人的服务器拿不到存着的授权码
    expect((await t({ provider: "custom", user: B, host: "imap.example.com" })).json).toMatchObject({ code: "no_auth" });
    expect((await t({ provider: "custom", user: B, host: "imap.gmail.com", port: 1993 })).json).toMatchObject({ code: "no_auth" });
  });

  it("every mailbox is checked against private addresses, saved ones too", async () => {
    await add(A);
    await add("intranet@example.com", { provider: "custom", host: "127.0.0.1", authCode: "LOCALCODE", skipTest: true });
    vi.stubEnv("MAIL_ALLOW_PRIVATE_HOST", "");
    fake.logins = [];
    const r = await call(db, "POST", "/api/mail/sync", {});
    expect(r.json.mailboxes[1]).toMatchObject({ ok: false });
    expect(r.json.mailboxes[1].message).toContain("不允许连接本机或内网");
    expect(fake.logins).not.toContain("intranet@example.com");
    expect((await testMailLogin({ user: "x@example.com", authCode: "LOCALCODE", host: "10.0.0.8", port: 993 })).ok).toBe(false);
  });
});

describe("旧设置", () => {
  it("the single mailbox of v3.3.0 becomes the first one, code included", async () => {
    const box = { provider: "qq", user: A, host: "imap.qq.com", port: 993, auth: seal(PASS[A], join(dir, "secret.key")), verifiedAt: null, savedAt: "2026-12-01T00:00:00.000Z" };
    writeFileSync(file, JSON.stringify({ mailbox: box, setupDone: true }));
    expect(mailAccounts()).toMatchObject([{ id: "main", enabled: true, user: A, authCode: PASS[A], source: "settings" }]);
    boxOf(A).mails = [mail(1)];
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, inserted: 1 });

    await add(B);
    expect(mailAccounts().map((m) => m.id)[0]).toBe("main");
    expect(readAppSettings().setupDone).toBe(true);
  });

  it("keeps writing the old field with the first enabled mailbox, so an older version still works", async () => {
    const a = await add(A);
    const b = await add(B);
    const disk = () => JSON.parse(readFileSync(file, "utf8"));
    expect(disk().mailbox).toMatchObject({ provider: "qq", user: A, host: "imap.qq.com", port: 993 });
    expect(disk().mailbox.auth).toEqual(disk().mailboxes[0].auth);
    await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: false });
    expect(disk().mailbox.user).toBe(B);

    // 旧版本存过一次设置：列表没了，剩下的那个还在
    const { mailboxes: _gone, ...old } = disk();
    writeFileSync(file, JSON.stringify(old));
    // 设置按文件时间缓存；两次写挨得太近时间会一样，真实使用里隔着一次重启
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(mailAccounts()).toMatchObject([{ id: "main", user: B, authCode: PASS[B] }]);
    expect(b).not.toBe("main");
  });

  it("the old field takes a mailbox that can log in, and is empty when all are stopped", async () => {
    const a = await add(A);
    const b = await add(B);
    const old = () => JSON.parse(readFileSync(file, "utf8")).mailbox;
    await call(db, "DELETE", `/api/settings/mail/auth?id=${a}`);
    expect(old().user).toBe(B);
    // 旧版本不认停用：给了它就又开始读
    for (const id of [a, b]) await call(db, "PUT", "/api/settings/mail/enabled", { id, enabled: false });
    expect(old()).toBeNull();
    expect((await settings()).mailboxes).toHaveLength(2);
  });

  it("saving another setting keeps every mailbox", async () => {
    await add(A);
    await add(B);
    saveTrackPollMinutes(30);
    expect(mailAccounts().map((m) => m.authCode)).toEqual([PASS[A], PASS[B]]);
  });

  it(".env still works alone, and gives way once a mailbox is saved on the page", async () => {
    vi.stubEnv("MAIL_PROVIDER", "sina-vip");
    vi.stubEnv("MAIL_USER", "demo@vip.sina.com");
    vi.stubEnv("MAIL_AUTH_CODE", "ENVCODE-1");
    expect(mailAccounts()).toMatchObject([{ id: "env", source: "env", host: "imap.vip.sina.com", port: 993 }]);
    await add(A);
    expect(mailAccounts().map((m) => m.source)).toEqual(["settings"]);
  });
});

describe("逐个读", () => {
  it("reads one after another over a single connection, each with its own place", async () => {
    await add(A);
    await add(B);
    boxOf(A).mails = [mail(1), mail(2)];
    boxOf(B).mails = [mail(1)];
    fake.logins = [];
    fake.maxOpen = 0;
    const first = await syncMailInbox(db);
    expect(first).toMatchObject({ ok: true, runStatus: "ok", fetched: 3, inserted: 3 });
    expect(fake.logins).toEqual([A, B]);
    expect(fake.maxOpen).toBe(1);

    boxOf(A).mails.push(mail(3));
    boxOf(B).mails.push(mail(2), mail(3));
    expect(await syncMailInbox(db)).toMatchObject({ fetched: 3, inserted: 3, duplicates: 0, mailboxes: [{ fetched: 1 }, { fetched: 2 }] });
    expect(await db.select().from(syncRuns)).toHaveLength(2);
  });

  it("one refuses the login: the others are still read, and only that one pauses", async () => {
    const a = await add(A);
    const b = await add(B);
    boxOf(A).pass = "CHANGED-ELSEWHERE";
    boxOf(B).mails = [mail(1)];
    const r = await call(db, "POST", "/api/mail/sync", {});
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, runStatus: "partial", inserted: 1, failedMailboxes: 1 });
    expect(r.json.mailboxes).toMatchObject([
      { id: a, ok: false, errorKind: "auth" },
      { id: b, ok: true, inserted: 1 },
    ]);

    let s = await state();
    expect(s.state).toBe("some_failed");
    expect(s.mailboxes).toMatchObject([
      { id: a, label: "al***mo@qq.com", state: "auth_failed", paused: true, errorKind: "auth" },
      { id: b, label: "br***mo@gmail.com", state: "ok", paused: false, error: null },
    ]);
    expect(s.lastRun).toMatchObject({ status: "partial", errorKind: "auth" });
    expect(s.lastRun.error).toMatch(/^al\*\*\*mo@qq\.com：登录失败/);

    // 定时：只去读没暂停的
    fake.logins = [];
    boxOf(B).mails.push(mail(2));
    const daily = await syncMailInbox(db, { mode: "daily" });
    expect(fake.logins).toEqual([B]);
    expect(daily).toMatchObject({ ok: true, runStatus: "ok", inserted: 1, mailboxes: [{ paused: true }, { ok: true }] });
    // 暂停的那个还看得出来
    expect((await state()).mailboxes[0]).toMatchObject({ state: "auth_failed", paused: true });

    // 换了授权码：马上恢复
    boxOf(A).mails = [mail(1)];
    await add(A, { authCode: "CHANGED-ELSEWHERE" });
    s = await state();
    expect(s.state).toBe("ok");
    expect(s.mailboxes[0]).toMatchObject({ state: "idle", paused: false });
    fake.logins = [];
    expect(await syncMailInbox(db, { mode: "daily" })).toMatchObject({ ok: true, runStatus: "ok" });
    expect(fake.logins).toEqual([A, B]);
  });

  it("the last one is down: what the first brought in stays, and the error survives a restart", async () => {
    await add(A);
    const b = await add(B);
    boxOf(A).mails = [amazonOrder(1, "204-1234567-0000001")];
    boxOf(B).down = true;
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, runStatus: "partial", processed: 1 });
    expect(await db.select().from(orders)).toHaveLength(1);
    resetMailLiveState();
    const s = await state();
    expect(s.state).toBe("some_failed");
    expect(s.mailboxes[1]).toMatchObject({ id: b, state: "failed", errorKind: "network", paused: false });
  });

  it("all fail: the pull fails and names each; scheduled pulls wait when all are paused", async () => {
    await add(A);
    await add(B);
    boxOf(A).pass = "NEW-1";
    boxOf(B).pass = "NEW-2";
    const r = await call(db, "POST", "/api/mail/sync", {});
    expect(r.status).toBe(503);
    expect(r.json.message).toContain("al***mo@qq.com：登录失败");
    expect(r.json.message).toContain("br***mo@gmail.com：登录失败");
    const s = await state();
    expect(s.state).toBe("auth_failed");
    expect(s.autoPaused).not.toBeNull();
    fake.logins = [];
    expect(await syncMailInbox(db, { mode: "daily" })).toMatchObject({ ok: false, paused: true });
    expect(fake.logins).toEqual([]);
  });

  it("a stopped mailbox is not read; it picks up where it was when turned on again", async () => {
    const a = await add(A);
    await add(B);
    boxOf(A).mails = [mail(1)];
    await syncMailInbox(db);
    await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: false });
    boxOf(A).mails.push(mail(2));
    fake.logins = [];
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, fetched: 0 });
    expect(fake.logins).toEqual([B]);
    expect((await state()).mailboxes[0]).toMatchObject({ state: "disabled" });
    expect((await call(db, "POST", "/api/mail/sync", { mailboxId: a })).json).toMatchObject({ ok: false, message: expect.stringContaining("已停用") });

    await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: true });
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, fetched: 1, inserted: 1, duplicates: 0 });
  });

  it("stopped or turned off in the middle of a pull: the rest are left alone", async () => {
    await add(A);
    const b = await add(B);
    await add(C);
    fake.logins = [];
    fake.onLogin = async (user) => {
      if (user === A) await call(db, "PUT", "/api/settings/mail/enabled", { id: b, enabled: false });
    };
    expect(await syncMailInbox(db)).toMatchObject({ ok: true });
    expect(fake.logins).toEqual([A, C]);

    await call(db, "PUT", "/api/settings/mail/enabled", { id: b, enabled: true });
    fake.logins = [];
    fake.onLogin = async (user) => {
      if (user === A) await call(db, "POST", "/api/mail/sync/stop");
    };
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, stopped: true, runStatus: "partial", mailboxes: [{}, { skipped: true }, { skipped: true }] });
    expect(fake.logins).toEqual([A]);
    expect((await state()).lastRun.errorKind).toBe("stopped");
  });

  it.each([
    ["removed", "DELETE", "/api/settings/mail?id="],
    ["stopped", "PUT", "/api/settings/mail/enabled"],
    ["its code cleared", "DELETE", "/api/settings/mail/auth?id="],
  ])("%s while its mails are being read: ends after that batch, the next mailbox is still read", async (_what, method, path) => {
    const a = await add(A);
    await add(B);
    boxOf(A).mails = Array.from({ length: 30 }, (_, i) => mail(i + 1));
    boxOf(B).mails = [mail(1)];
    fake.onFetch = async (user, uid) => {
      if (user === A && uid === 3) await (method === "PUT" ? call(db, method, path, { id: a, enabled: false }) : call(db, method, path + a));
    };
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, fetched: 11, stopped: false });

    // 接回来：从读完的地方接着，一封不漏
    fake.onFetch = null;
    await add(A);
    await call(db, "PUT", "/api/settings/mail/enabled", { id: (await settings()).mailboxes.find((m: { user: string }) => m.user === A).id, enabled: true });
    expect(await syncMailInbox(db)).toMatchObject({ ok: true, fetched: 20, inserted: 20 });
  });

  it("stopped before the first batch of a new mailbox: nothing is marked as read", async () => {
    const a = await add(A);
    boxOf(A).mails = [mail(1), mail(2)];
    fake.onLogin = async () => void (await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: false }));
    expect(await syncMailInbox(db)).toMatchObject({ fetched: 0 });
    fake.onLogin = null;
    await call(db, "PUT", "/api/settings/mail/enabled", { id: a, enabled: true });
    expect(await syncMailInbox(db)).toMatchObject({ fetched: 2, inserted: 2 });
  });

  it("the last 7 days is an extra read: older mails not read yet still come next time", async () => {
    await add(A);
    boxOf(A).mails = [mail(1)];
    await syncMailInbox(db);
    boxOf(A).mails.push(mail(2, { date: new Date(Date.now() - 12 * DAY) }), mail(3));
    expect(await syncMailInbox(db, { range: "7d" })).toMatchObject({ inserted: 1 });
    expect(await syncMailInbox(db)).toMatchObject({ inserted: 1, duplicates: 1 });
  });

  it("the server rebuilt the mailbox (UIDVALIDITY changed): new mails with small numbers are read", async () => {
    await add(A);
    boxOf(A).mails = [mail(5000)];
    await syncMailInbox(db);
    boxOf(A).validity = "2";
    boxOf(A).mails = [mail(1)];
    expect(await syncMailInbox(db)).toMatchObject({ inserted: 1 });
    boxOf(A).mails.push(mail(2));
    expect(await syncMailInbox(db)).toMatchObject({ fetched: 1, inserted: 1 });
  });

  it("by date: all enabled ones by default, or just the chosen one; the estimate follows", async () => {
    await add(A);
    const b = await add(B);
    const old = new Date("2026-11-05T04:00:00Z");
    boxOf(A).mails = [mail(1, { date: old })];
    boxOf(B).mails = [mail(1, { date: old }), mail(2, { date: old })];
    const win = { from: "2026-11-05T00:00", to: "2026-11-05T23:59" };
    expect((await call(db, "POST", "/api/mail/count", win)).json).toMatchObject({ ok: true, count: 3, missing: 0 });
    expect((await call(db, "POST", "/api/mail/count", { ...win, mailboxId: b })).json).toMatchObject({ ok: true, count: 2 });

    fake.logins = [];
    expect((await call(db, "POST", "/api/mail/sync", { range: "window", ...win, mailboxId: b })).json).toMatchObject({ ok: true, inserted: 2 });
    expect(fake.logins).toEqual([B]);
    expect((await call(db, "POST", "/api/mail/sync", { range: "window", ...win })).json).toMatchObject({ ok: true, fetched: 3, inserted: 1, duplicates: 2 });
    expect((await call(db, "POST", "/api/mail/sync", { mailboxId: "gone" })).json).toMatchObject({ ok: false, message: expect.stringContaining("找不到") });

    boxOf(A).down = true;
    resetMailCountCache();
    expect((await call(db, "POST", "/api/mail/count", win)).json).toMatchObject({ ok: true, count: 2, missing: 1 });
  });

  it("the estimate does not retry a login that is paused", async () => {
    await add(A);
    await add(B);
    boxOf(A).pass = "NEW-1";
    await syncMailInbox(db);
    fake.logins = [];
    const r = await call(db, "POST", "/api/mail/count", { from: "2026-11-05T00:00", to: "2026-11-05T23:59" });
    expect(r.json).toMatchObject({ ok: true, missing: 1 });
    expect(fake.logins).toEqual([B]);
  });

  it("the chosen mailbox is kept while writes are frozen", async () => {
    await add(A);
    const b = await add(B);
    boxOf(A).mails = [mail(1)];
    boxOf(B).mails = [mail(1)];
    await enqueueDeferredInbound(db, "mail_sync", { process: true, mode: "manual", mailboxId: b });
    fake.logins = [];
    await flushDeferredInbounds(db);
    expect(fake.logins).toEqual([B]);
    expect((await db.select().from(deferredInbounds))[0]).toMatchObject({ status: "processed" });
  });

  it("a mailbox stopped while its pull waits in line says so", async () => {
    const a = await add(A);
    const b = await add(B);
    fake.logins = [];
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const started = new Promise<void>((r) => {
      fake.onLogin = async () => {
        r();
        await held;
      };
    });
    const first = syncMailInbox(db, { mailboxId: a });
    await started;
    const second = syncMailInbox(db, { mailboxId: b });
    await call(db, "PUT", "/api/settings/mail/enabled", { id: b, enabled: false });
    release();
    await first;
    expect(await second).toMatchObject({ ok: false, message: "这个邮箱刚被删掉或停用，没有拉" });
    expect(fake.logins).toEqual([A]);
  });

  it("立即同步 reads every enabled mailbox and says which one failed", async () => {
    await add(A);
    await add(B);
    boxOf(B).pass = "NEW-1";
    boxOf(A).mails = [mail(1)];
    fake.logins = [];
    const r = await runDailySync(db, { mode: "manual" });
    expect(fake.logins).toEqual([A, B]);
    expect(r.steps.mail).toBe("ok");
    expect(r.summary).toContain("br***mo@gmail.com 没读成");
  });
});

describe("同一封信、同一个订单只记一次", () => {
  it("the same mail in two mailboxes is one record", async () => {
    await add(A);
    await add(B);
    const same = amazonOrder(1, "204-1234567-0000002");
    boxOf(A).mails = [same];
    boxOf(B).mails = [{ ...same, uid: 7 }];
    expect(await syncMailInbox(db)).toMatchObject({ inserted: 1, duplicates: 1 });
    expect(await db.select().from(sourceRecords)).toHaveLength(1);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("two different mails about the same order from two mailboxes: one order", async () => {
    await add(A);
    await add(B);
    boxOf(A).mails = [amazonOrder(1, "204-1234567-0000003")];
    boxOf(B).mails = [amazonOrder(1, "204-1234567-0000003", { id: "forwarded-copy@example.com" })];
    expect(await syncMailInbox(db)).toMatchObject({ inserted: 2 });
    const list = await db.select().from(orders);
    expect(list.map((o) => o.orderNo)).toEqual(["204-1234567-0000003"]);
  });

  it("the same Message-ID with another subject is another mail", async () => {
    await add(A);
    await add(B);
    boxOf(A).mails = [mail(1, { id: "reused@example.com", subject: "Demo one" })];
    boxOf(B).mails = [mail(1, { id: "reused@example.com", subject: "Demo two" })];
    expect(await syncMailInbox(db)).toMatchObject({ inserted: 2, duplicates: 0 });
  });

  it("mails without a Message-ID: same UID in two mailboxes of one provider no longer swallows one", async () => {
    const A2 = "anna.demo@qq.com";
    fake.boxes.set(A2, { pass: "CODEDDDD-1", mails: [] } satisfies FakeBox);
    await add(A);
    await add(A2, { authCode: "CODEDDDD-1" });
    const date = new Date("2026-12-10T02:00:00Z");
    const same = { id: null, subject: "Demo copy", body: "Same text", date };
    boxOf(A).mails = [mail(5, { id: null, subject: "Demo only A" }), mail(6, same)];
    boxOf(A2).mails = [mail(5, { id: null, subject: "Demo only A2" }), mail(9, same)];
    expect(await syncMailInbox(db)).toMatchObject({ fetched: 4, inserted: 3, duplicates: 1 });
    expect((await db.select().from(sourceRecords)).map((r) => r.subject).sort()).toEqual(["Demo copy", "Demo only A", "Demo only A2"]);
  });

  it("mails without a Message-ID that an older version stored as uid-N are not taken in twice", async () => {
    await add(A);
    const date = new Date(Math.floor((Date.now() - DAY) / 1000) * 1000);
    await db.insert(sourceRecords).values({
      source: "qq_mail",
      externalId: "uid-5",
      receivedAt: date,
      subject: "Demo old",
      processStatus: "processed",
      dedupeKey: "qq_mail｜uid-5",
    });
    boxOf(A).mails = [mail(5, { id: null, subject: "Demo old", date })];
    expect(await syncMailInbox(db, { range: "7d" })).toMatchObject({ fetched: 1, inserted: 0, duplicates: 1 });
    // 同一个 UID、不同的信：照收
    boxOf(A).mails = [mail(5, { id: null, subject: "Demo new", date })];
    expect(await syncMailInbox(db, { range: "7d" })).toMatchObject({ inserted: 1 });
  });
});

describe("授权码和地址不外露", () => {
  it("not in answers, records, errors or the settings file", async () => {
    await add(A);
    const b = await add(B);
    boxOf(A).pass = "ROTATED-1";
    boxOf(B).pass = "ROTATED-2";
    const answers = [
      await call(db, "POST", "/api/mail/sync", {}),
      await call(db, "POST", "/api/mail/count", { from: "2026-11-05T00:00", to: "2026-11-05T23:59" }),
      await call(db, "POST", "/api/settings/mail/test", { provider: "gmail", user: B }),
      await call(db, "GET", "/api/mail/state"),
      await call(db, "GET", "/api/settings"),
      await call(db, "GET", "/api/settings/mail"),
      await call(db, "PUT", "/api/settings/mail/enabled", { id: b, enabled: false }),
      await call(db, "DELETE", `/api/settings/mail/auth?id=${b}`),
      await call(db, "DELETE", `/api/settings/mail?id=${b}`),
    ];
    const seen = answers.map((r) => r.text).join("\n");
    const rows = JSON.stringify([await db.select().from(auditLogs), await db.select().from(syncRuns)]);
    for (const code of [PASS[A], PASS[B]]) {
      expect(seen).not.toContain(code);
      expect(rows).not.toContain(code);
      expect(readFileSync(file, "utf8")).not.toContain(code);
    }
    // 完整地址只在管理员自己的邮箱设置里出现；状态、拉取结果、操作记录里都打码
    expect(rows).not.toContain(A);
    expect(rows).not.toContain(B);
    for (const r of answers.slice(0, 5)) {
      expect(r.text).not.toContain(A);
      expect(r.text).not.toContain(B);
    }
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "settings.mail_enabled")))[0]!.summary).toBe("邮件接入：停用 br***mo@gmail.com");
  });

  it("two addresses that look the same once masked get a number", () => {
    const labels = mailAccountLabels([
      { id: "1", user: "ab@qq.com" },
      { id: "2", user: "cd@qq.com" },
      { id: "3", user: "ef@gmail.com" },
    ]);
    expect([...labels.values()]).toEqual(["***@qq.com", "***@qq.com（2）", "***@gmail.com"]);
  });

  it("the anonymised sample hides every own address, stopped ones too", async () => {
    await add(A);
    const b = await add(B);
    await call(db, "PUT", "/api/settings/mail/enabled", { id: b, enabled: false });
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "gmail",
        externalId: "sample@example.com",
        receivedAt: new Date(),
        subject: "Demo",
        rawText: `Hello bruno.demo, sent to ${B} and ${A}`,
        dedupeKey: "gmail｜sample@example.com",
      })
      .returning();
    const text = JSON.stringify(await mailSample(db, row!.id, []));
    expect(text).not.toContain("bruno.demo");
    expect(text).not.toContain("alice.demo");
  });
});
