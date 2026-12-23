/**
 * v3.4.1：看板刚开机、网络还没通时，有几个包裹没查到，以前整次记成「失败」，
 * 还把没查到的当成刚查过，要等 6 小时。现在记「部分失败」，过几分钟只补没查到的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { desc, eq, sql } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const net = vi.hoisted(() => ({ down: new Set<string>(), asked: [] as string[] }));
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  queryWithActiveProvider: async (no: string) => {
    net.asked.push(no);
    return net.down.has(no)
      ? { ok: false, events: [], message: "fetch failed", provider: "fake", errorClass: "network" }
      : { ok: true, events: [{ time: "2026-12-20T08:00:00Z", description: "Departed" }], status: "transit", provider: "fake" };
  },
}));

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { auditLogs, packages, syncRuns } = await import("../../server/db/schema.ts");
const { dailySyncSchedule, offlineRetryAt, runDailySync, startDailySyncScheduler } = await import("../../server/services/dailySync.ts");
const { getPackageTrackMeta, refreshPackageTrack } = await import("../../server/services/trackRefresh.ts");
type AppDb = Awaited<ReturnType<typeof createMemoryDb>>["db"];

const MIN = 60_000;
const NOS = ["TESTNET001", "TESTNET002", "TESTNET003", "TESTNET004"];

describe("网络没通时的自动同步", () => {
  let db: AppDb;
  let client: PGlite;
  let dir: string;
  const saved = { ...process.env };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "offline-"));
    process.env.APP_SETTINGS_PATH = join(dir, "app-settings.json");
    process.env.FX_REFRESH = "0";
    for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE"]) delete process.env[k];
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.close();
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    net.down.clear();
    net.asked.length = 0;
    await db.execute(sql`DELETE FROM sync_runs`);
    await db.execute(sql`DELETE FROM audit_logs`);
    await db.execute(sql`DELETE FROM packages`);
    await db.insert(packages).values(NOS.map((trackingNo) => ({ carrier: "DHL", trackingNo, stage: "in_transit" })));
  });

  const idOf = async (no: string) => (await db.select().from(packages).where(eq(packages.trackingNo, no)))[0]!;
  const lastRun = async () => (await db.select().from(syncRuns).where(eq(syncRuns.kind, "daily_sync")).orderBy(desc(syncRuns.startedAt)).limit(1))[0]!;

  it("有的没查到记「部分失败」，写清几个、为什么", async () => {
    net.down.add(NOS[0]!);
    const r = await runDailySync(db, { mode: "daily" });
    expect(r.runStatus).toBe("partial");
    expect(r.steps.track).toBe("partial");
    expect(r.summary).toContain("查到3/没查到1（网络没通）");
    expect((await lastRun()).error).toMatch(/^\[network\] /);
  });

  it("全都没查到还是「失败」", async () => {
    for (const n of NOS) net.down.add(n);
    const r = await runDailySync(db, { mode: "daily" });
    expect(r.runStatus).toBe("failed");
  });

  it("没查到的不算查过，包裹不动；网络好了马上能再查", async () => {
    net.down.add(NOS[0]!);
    const before = await idOf(NOS[0]!);
    const r = await refreshPackageTrack(db, before.id);
    expect(r.ok).toBe(false);
    expect(r.lastTrackedAt).toBeNull();
    expect((await getPackageTrackMeta(db, before.id))!.lastTrackedAt).toBeNull();
    expect((await idOf(NOS[0]!)).updatedAt).toEqual(before.updatedAt);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "package.track_offline"))).toHaveLength(1);
    net.down.clear();
    const again = await refreshPackageTrack(db, before.id);
    expect(again.ok && "eventCount" in again && again.eventCount).toBe(1);
    expect((await getPackageTrackMeta(db, before.id))!.lastTrackedAt).toBeTruthy();
  });

  it("补查只查没查到的，查到了这次就算成功", async () => {
    net.down.add(NOS[1]!);
    await runDailySync(db, { mode: "daily" });
    // 半小时后再补：平常 10 分钟就会重查，补查不重查，省额度
    await db.execute(sql`UPDATE audit_logs SET created_at = created_at - interval '30 minutes'`);
    net.down.clear();
    net.asked.length = 0;
    const r = await runDailySync(db, { mode: "daily", retry: true });
    expect(net.asked).toEqual([NOS[1]]);
    expect(r.runStatus).toBe("ok");
    expect((await lastRun()).error).toBeNull();
  });

  it("5、15、30 分钟后各试一次，再不通就等下次；两小时前的不算", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    const run = (minAgo: number, error: string | null = "[network] x") => ({ status: "partial", error, startedAt: new Date(now - minAgo * MIN), finishedAt: new Date(now - minAgo * MIN) });
    expect(offlineRetryAt([], now)).toBeNull();
    expect(offlineRetryAt([run(1, null)], now)).toBeNull();
    expect(offlineRetryAt([run(1, "查件失败：额度用尽")], now)).toBeNull();
    expect(offlineRetryAt([run(1)], now)).toBe(now + 4 * MIN);
    expect(offlineRetryAt([run(1), run(6)], now)).toBe(now + 14 * MIN);
    expect(offlineRetryAt([run(1), run(16), run(22)], now)).toBe(now + 29 * MIN);
    expect(offlineRetryAt([run(1), run(31), run(46), run(52)], now)).toBeNull();
    expect(offlineRetryAt([run(1), run(6, null), run(12)], now)).toBe(now + 4 * MIN);
    expect(offlineRetryAt([run(1), run(361), run(366), run(372)], now)).toBe(now + 4 * MIN);
  });

  const planned = async () => {
    const s = startDailySyncScheduler(db);
    for (let i = 0; i < 100 && !dailySyncSchedule().nextAt; i++) await new Promise((r) => setTimeout(r, 10));
    const at = { ...dailySyncSchedule() };
    s.stop();
    return at;
  };

  it("排定时：没通就 5 分钟后补，重启也记得；通了按平常的来；定时关了不补", async () => {
    process.env.DAILY_SYNC_MINUTES = "360";
    net.down.add(NOS[2]!);
    await runDailySync(db, { mode: "daily" });
    const soon = await planned();
    expect(soon.retry).toBe(true);
    expect((Date.parse(soon.nextAt!) - Date.now()) / MIN).toBeCloseTo(5, 0);

    process.env.DAILY_SYNC_MINUTES = "0";
    expect((await planned()).enabled).toBe(false);

    process.env.DAILY_SYNC_MINUTES = "360";
    net.down.clear();
    await runDailySync(db, { mode: "daily", retry: true });
    const usual = await planned();
    expect(usual.retry).toBe(false);
    expect(Date.parse(usual.nextAt!) - Date.now()).toBeGreaterThan(300 * MIN);
  });
});
