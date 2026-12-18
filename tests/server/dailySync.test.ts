/**
 * 方案 14: the daily sync runs on the server. Unconfigured steps (mail,
 * Notion) are skipped, not failed, and each run is one daily_sync row that
 * GET /api/sync/status reports.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { syncRuns } from "../../server/db/schema.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import {
  dailySyncMinutes,
  dailySyncSchedule,
  runDailySync,
  startDailySyncScheduler,
} from "../../server/services/dailySync.ts";
import { createOrder } from "../../server/services/orders.ts";

async function call(db: AppDb, method: string, path: string) {
  let body = "";
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    req: { headers: {} },
    setHeader() {},
    end(data?: string) {
      body = String(data || "");
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  const url = new URL(`http://127.0.0.1${path}`);
  const req = {
    method,
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("{}");
    },
    on() {
      return req;
    },
  };
  await dispatch(ROUTES, {
    req: req as unknown as IncomingMessage,
    res: res as unknown as ServerResponse,
    url,
    path: url.pathname,
    db,
  });
  return { status: res.statusCode, json: JSON.parse(body) };
}

describe("server daily sync", () => {
  let db: AppDb;
  let client: PGlite;
  const saved = { ...process.env };

  beforeAll(async () => {
    process.env.TRACK_PROVIDER = "mock";
    delete process.env.MAIL_PROVIDER;
    delete process.env.MAIL_USER;
    delete process.env.MAIL_AUTH_CODE;
    delete process.env.NOTION_TOKEN;
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    await createOrder(db, {
      platform: "Mock",
      orderNo: "DAILY-1",
      status: "运输中",
      items: [{ name: "Daily" }],
      package: { carrier: "mock", trackingNo: "MOCKDAILY001" },
      actor: "test",
    });
  });

  afterAll(async () => {
    process.env = saved;
    await client.close();
  });

  it("skips unconfigured mail and Notion instead of failing", async () => {
    const result = await runDailySync(db, { mode: "manual", actor: "test" });
    expect(result.steps).toEqual({ mail: "skipped", track: "ok", notion: "skipped" });
    expect(result.ok).toBe(true);
    expect(result.summary).toMatch(/邮件未配置/);
    expect(result.summary).toMatch(/查件/);

    const [row] = await db.select().from(syncRuns).where(eq(syncRuns.id, result.runId));
    expect(row?.kind).toBe("daily_sync");
    expect(row?.status).toBe("ok");
    expect(row?.error).toBeNull();
    // no failed mail_sync row is written for an unconfigured mailbox
    const mailRows = await db.select().from(syncRuns).where(eq(syncRuns.kind, "mail_sync"));
    expect(mailRows).toHaveLength(0);
  });

  it("v2.38.0 mail set to manual: the scheduled run skips the mailbox", async () => {
    const dir = mkdtempSync(join(tmpdir(), "daily-mail-auto-"));
    const before = { ...process.env };
    process.env.APP_SETTINGS_PATH = join(dir, "app-settings.json");
    process.env.MAIL_PROVIDER = "custom";
    process.env.MAIL_USER = "demo@example.com";
    process.env.MAIL_AUTH_CODE = "not-a-real-code";
    process.env.MAIL_IMAP_HOST = "imap.example.com";
    try {
      writeFileSync(process.env.APP_SETTINGS_PATH, JSON.stringify({ mailAuto: false }));
      const result = await runDailySync(db, { mode: "daily", actor: "test" });
      expect(result.steps.mail).toBe("skipped");
      expect(result.summary).toMatch(/邮件手动模式，跳过/);
      const mailRows = await db.select().from(syncRuns).where(eq(syncRuns.kind, "mail_sync"));
      expect(mailRows).toHaveLength(0);
    } finally {
      process.env = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("POST /api/sync/daily runs it and GET /api/sync/status reports it", async () => {
    const post = await call(db, "POST", "/api/sync/daily");
    expect(post.status).toBe(200);
    expect(post.json.runStatus).toBe("ok");

    const status = await call(db, "GET", "/api/sync/status");
    expect(status.json.daily.latest.id).toBe(post.json.runId);
    expect(status.json.daily.lastOkAt).toBeTruthy();
    expect(status.json.mailConfigured).toBe(false);
  });

  it("reads DAILY_SYNC_MINUTES (default 6 h, 0 = off)", () => {
    delete process.env.DAILY_SYNC_MINUTES;
    expect(dailySyncMinutes()).toBe(360);
    process.env.DAILY_SYNC_MINUTES = "0";
    expect(dailySyncMinutes()).toBe(0);
    const s = startDailySyncScheduler(db);
    expect(dailySyncSchedule().enabled).toBe(false);
    s.stop();
  });

  it("times the next run from the last one, not from startup", async () => {
    process.env.DAILY_SYNC_MINUTES = "60";
    const s = startDailySyncScheduler(db);
    for (let i = 0; i < 50 && !dailySyncSchedule().nextAt; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const next = Date.parse(dailySyncSchedule().nextAt!);
    s.stop();
    // a run just happened above, so the next one is ~60 min out, not 5 s
    expect(next - Date.now()).toBeGreaterThan(55 * 60_000);
  });
});
