/**
 * v2.4.0: 设置 → 同步时间 drives the running scheduler; order dates and
 * amounts a person typed loosely are a 400 naming the field, never the
 * "Invalid time value" crash.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { dispatch } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import { dailySyncSchedule, startDailySyncScheduler } from "../../server/services/dailySync.ts";
import { readAppSettings } from "../../server/services/appSettings.ts";

async function call(db: AppDb, method: string, path: string, body?: unknown) {
  let text = "";
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    req: { headers: {} },
    setHeader() {},
    end(data?: string) {
      text = String(data || "");
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  const url = new URL(`http://127.0.0.1${path}`);
  const req = {
    method,
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(body ?? {}));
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
  return { status: res.statusCode, json: JSON.parse(text) };
}

describe("sync schedule + loose order fields over HTTP", () => {
  let db: AppDb;
  let client: PGlite;
  let dir = "";
  let scheduler: { stop(): void };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wuliu-sync-sched-"));
    vi.stubEnv("APP_SETTINGS_PATH", join(dir, "app-settings.json"));
    vi.stubEnv("DAILY_SYNC_MINUTES", "0");
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    scheduler = startDailySyncScheduler(db);
  });

  afterAll(async () => {
    scheduler.stop();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
    await client.close();
  });

  it("starts from .env (off), then follows the page's choice at once", async () => {
    const first = await call(db, "GET", "/api/settings");
    expect(first.json.sync).toMatchObject({ source: "env", nextAt: null, label: "定时同步已关闭" });
    expect(first.json.sync.config.mode).toBe("off");

    const put = await call(db, "PUT", "/api/settings/sync", {
      config: { mode: "times", everyMinutes: 360, times: ["08:00", "20:00"], weekdays: [1, 2, 3, 4, 5, 6, 7], dates: [] },
    });
    expect(put.status).toBe(200);
    expect(put.json.sync).toMatchObject({ source: "settings", label: "每天 08:00、20:00" });
    const next = Date.parse(put.json.sync.nextAt);
    expect(next - Date.now()).toBeGreaterThan(0);
    expect(next - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 1_000);
    // the slot is 08:00 or 20:00 Shanghai = 00:00 / 12:00 UTC (unless a missed one runs first)
    // 08:00 or 20:00 Shanghai = 00:00 / 12:00 UTC: a slot passed before saving is not run now
    const at = new Date(next);
    expect([0, 12]).toContain(at.getUTCHours());
    expect(at.getUTCMinutes()).toBe(0);
    expect(dailySyncSchedule()).toMatchObject({ enabled: true, mode: "times" });
    expect(readAppSettings().dailySync?.times).toEqual(["08:00", "20:00"]);

    const status = await call(db, "GET", "/api/sync/status");
    expect(status.json.daily.schedule.label).toBe("每天 08:00、20:00");
  });

  it("rejects a bad schedule and can go back to .env", async () => {
    const bad = await call(db, "PUT", "/api/settings/sync", { config: { mode: "times", times: [], weekdays: [1] } });
    expect(bad.status).toBe(400);
    expect(bad.json.message).toContain("至少要选一个时间");
    expect((await call(db, "PUT", "/api/settings/sync", {})).status).toBe(400);

    const reset = await call(db, "PUT", "/api/settings/sync", { config: null });
    expect(reset.json.sync.source).toBe("env");
    expect(dailySyncSchedule().enabled).toBe(false);
  });

  it("a one-off date with no regular schedule is still planned", async () => {
    const put = await call(db, "PUT", "/api/settings/sync", {
      config: { mode: "off", everyMinutes: 360, times: ["08:00"], weekdays: [1], dates: ["2099-01-02T09:30"] },
    });
    expect(put.json.sync.nextAt).toBe("2099-01-02T01:30:00.000Z");
    expect(put.json.sync.label).toBe("定时同步已关闭 · 另有 1 个指定时间");
  });

  it("a pasted date range or a bad amount is a 400, not Invalid time value", async () => {
    const range = await call(db, "POST", "/api/orders", {
      platform: "Acme Shop",
      orderNo: "ACME-RANGE-1",
      orderedAt: "2026-12-10～12-12",
      expectedDeliveryDate: "2026年12月15日 午前",
      amount: "$12.50",
    });
    expect(range.status).toBe(201);
    expect(range.json.order).toMatchObject({ amount: "12.5000", currency: "USD", expectedDeliveryDate: "2026-12-15" });
    expect(new Date(range.json.order.orderedAt).toISOString()).toBe("2026-12-09T16:00:00.000Z");

    const bad = await call(db, "POST", "/api/orders", { platform: "Acme Shop", orderNo: "ACME-RANGE-2", orderedAt: "上周" });
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ code: "invalid_field", field: "orderedAt" });

    const nan = await call(db, "POST", "/api/orders", { platform: "Acme Shop", orderNo: "ACME-RANGE-3", amount: "NaN" });
    expect(nan.status).toBe(400);
    expect(nan.json.field).toBe("amount");

    const patch = await call(db, "PATCH", `/api/orders/${range.json.order.id}`, { amount: "1,299", currency: "jpy" });
    expect(patch.status).toBe(200);
    const patchBad = await call(db, "PATCH", `/api/orders/${range.json.order.id}`, { expectedDeliveryDate: "下周" });
    expect(patchBad.status).toBe(400);
  });
});
