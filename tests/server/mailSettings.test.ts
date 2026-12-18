/**
 * v2.27.0 设置页填邮箱和授权码：只写不读、加密存在本机、先登录成功才保存、
 * 页面的设置优先于 .env、清除 / 删除后回到 .env。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";

const GOOD = "GOODCODE-7f3k9q";
const BAD = "BADCODE-000000";

vi.mock("../../server/services/mailIngest/imapSync.ts", async (orig) => {
  const real = await orig<typeof import("../../server/services/mailIngest/imapSync.ts")>();
  return {
    ...real,
    testMailLogin: vi.fn(async (input: { authCode: string; host: string; user: string }) =>
      input.authCode === GOOD
        ? { ok: true, message: "登录成功，收件箱有 3 封邮件。", total: 3, ms: 5 }
        : { ok: false, message: "登录失败：邮箱或授权码不对（注意要填授权码，不是邮箱登录密码），并确认邮箱已开启 IMAP。", ms: 5 },
    ),
  };
});

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { auditLogs } = await import("../../server/db/schema.ts");
const { effectiveMailConfig } = await import("../../server/services/appSettings.ts");
const { mailPublicStatus } = await import("../../server/services/mailIngest/config.ts");
const { seal, open } = await import("../../server/services/secretBox.ts");
const { testMailLogin } = await import("../../server/services/mailIngest/imapSync.ts");
const { call } = await import("./googleFake.ts");

describe("secretBox", () => {
  it("round-trips, and refuses a tampered box or another key", () => {
    const dir = mkdtempSync(join(tmpdir(), "wuliu-secret-"));
    const key = join(dir, "secret.key");
    const box = seal("hello-授权码", key);
    expect(JSON.stringify(box)).not.toContain("hello");
    expect(open(box, key)).toBe("hello-授权码");
    expect(open({ ...box, data: Buffer.from("xx").toString("base64") }, key)).toBeNull();
    expect(open(box, join(dir, "other.key"))).toBeNull();
    expect(open({ v: 2 }, key)).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("设置页 · 邮件接入", () => {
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
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wuliu-mail-settings-"));
    file = join(dir, "app-settings.json");
    vi.stubEnv("APP_SETTINGS_PATH", file);
    vi.stubEnv("SECRET_KEY_PATH", "");
    for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE", "MAIL_IMAP_HOST", "MAIL_IMAP_PORT"]) vi.stubEnv(k, "");
    vi.mocked(testMailLogin).mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("checks the form before logging in", async () => {
    const first = await call(db, "GET", "/api/settings/mail");
    expect(first.json).toMatchObject({ mailbox: null, source: null, env: { configured: false } });
    expect((first.json as { presets: { id: string }[] }).presets.map((p) => p.id)).toContain("qq");

    expect((await call(db, "PUT", "/api/settings/mail", { provider: "nope", user: "me@qq.com", authCode: GOOD })).json).toMatchObject({ code: "bad_provider" });
    expect((await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "not-an-email", authCode: GOOD })).json).toMatchObject({ code: "bad_user" });
    expect((await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "me@qq.com" })).json).toMatchObject({ code: "no_auth" });
    expect((await call(db, "PUT", "/api/settings/mail", { provider: "custom", user: "me@example.com", host: "bad host", authCode: GOOD })).json).toMatchObject({ code: "bad_host" });
    expect((await call(db, "PUT", "/api/settings/mail", { provider: "custom", user: "me@example.com", host: "imap.example.com", port: 70000, authCode: GOOD })).json).toMatchObject({ code: "bad_port" });
    expect(testMailLogin).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(false);
  });

  it("saves only after a good login; the code is sealed and never sent back", async () => {
    const bad = await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "me@qq.com", authCode: BAD });
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ code: "login_failed" });
    expect(existsSync(file)).toBe(false);

    const ok = await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "me@qq.com", authCode: ` ${GOOD} ` });
    expect(ok.status).toBe(200);
    expect(vi.mocked(testMailLogin).mock.calls.at(-1)![0]).toMatchObject({ host: "imap.qq.com", port: 993, authCode: GOOD });
    const text = JSON.stringify(ok.json);
    expect(text).not.toContain(GOOD);
    expect(ok.json).toMatchObject({ source: "settings", mailbox: { provider: "qq", user: "me@qq.com", hasAuthCode: true, unreadable: false } });
    expect((ok.json as { mailbox: { verifiedAt: string } }).mailbox.verifiedAt).toBeTruthy();

    const onDisk = readFileSync(file, "utf8");
    expect(onDisk).not.toContain(GOOD);
    expect(existsSync(join(dir, "secret.key"))).toBe(true);
    expect(effectiveMailConfig()).toMatchObject({ source: "settings", user: "me@qq.com", authCode: GOOD, host: "imap.qq.com" });
    expect(mailPublicStatus()).toMatchObject({ configured: true, source: "settings", userMasked: "***@qq.com" });

    const settings = await call(db, "GET", "/api/settings");
    expect(JSON.stringify(settings.json)).not.toContain(GOOD);
    expect((settings.json as { mail: unknown }).mail).toEqual({ configured: true, source: "settings", userMasked: "***@qq.com", auto: true });

    const logs = await db.select().from(auditLogs);
    expect(JSON.stringify(logs)).not.toContain(GOOD);
    expect(logs.some((l) => l.action === "settings.mail_save")).toBe(true);
  });

  it("reuses the saved code for the same address only", async () => {
    await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "me@qq.com", authCode: GOOD });
    const t = await call(db, "POST", "/api/settings/mail/test", { provider: "qq", user: "ME@qq.com" });
    expect(t.json).toMatchObject({ ok: true });
    const other = await call(db, "POST", "/api/settings/mail/test", { provider: "qq", user: "you@qq.com" });
    expect(other.json).toMatchObject({ code: "no_auth" });
    // 不填授权码再保存（换服务商的端口等）：留着原来的
    const again = await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "me@qq.com" });
    expect(again.status).toBe(200);
    expect(effectiveMailConfig().authCode).toBe(GOOD);
  });

  it("the page wins over .env; clearing and removing fall back", async () => {
    vi.stubEnv("MAIL_PROVIDER", "163");
    vi.stubEnv("MAIL_USER", "env@163.com");
    vi.stubEnv("MAIL_AUTH_CODE", "ENVCODE-1");
    expect(effectiveMailConfig()).toMatchObject({ source: "env", user: "env@163.com" });
    await call(db, "PUT", "/api/settings/mail", { provider: "custom", user: "me@example.com", host: "IMAP.Example.com", port: 143, authCode: GOOD });
    expect(effectiveMailConfig()).toMatchObject({ source: "settings", host: "imap.example.com", port: 143, authCode: GOOD });

    const cleared = await call(db, "DELETE", "/api/settings/mail/auth");
    expect(cleared.json).toMatchObject({ mailbox: { hasAuthCode: false } });
    expect(mailPublicStatus().configured).toBe(false);

    const removed = await call(db, "DELETE", "/api/settings/mail");
    expect(removed.json).toMatchObject({ mailbox: null, source: "env" });
    expect(effectiveMailConfig()).toMatchObject({ source: "env", authCode: "ENVCODE-1" });
    expect((await call(db, "DELETE", "/api/settings/mail")).status).toBe(404);
  });

  it("a code that cannot be opened here asks to be filled again", async () => {
    await call(db, "PUT", "/api/settings/mail", { provider: "qq", user: "me@qq.com", authCode: GOOD });
    writeFileSync(join(dir, "secret.key"), `${"ab".repeat(32)}\n`);
    const v = await call(db, "GET", "/api/settings/mail");
    expect(v.json).toMatchObject({ mailbox: { hasAuthCode: true, unreadable: true } });
    expect(mailPublicStatus().configured).toBe(false);
  });

  it("an old plain v1 mail block is still ignored", () => {
    writeFileSync(file, JSON.stringify({ mail: { provider: "qq", user: "old@qq.com", authCode: "OLD-PLAIN" } }));
    expect(effectiveMailConfig().source).toBeNull();
  });
});
