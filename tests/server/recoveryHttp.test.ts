/**
 * Live HTTP, supervised like the launcher does it (restart on exit code 75):
 * a damaged database starts the board in 恢复模式; choosing a backup restarts
 * it with the data back; a normal restore from 设置 works the same way.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../../server/db/schema.ts";
import type { AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder } from "../../server/services/orders.ts";
import { freePort, spawnTestServer, stopProcessTree, testServerEnv } from "./helpers/testServer.ts";

describe("恢复模式 and restore over HTTP (supervised)", () => {
  let dir = "";
  let base = "";
  let child: ChildProcess | null = null;
  let stopping = false;
  let starts = 0;
  let output = "";

  function startSupervised(port: number) {
    starts++;
    child = spawnTestServer(testServerEnv(join(dir, "home"), port, { BOARD_SUPERVISED: "1", TRACK_PROVIDER: "mock" }));
    child.stdout!.on("data", (b) => (output += b));
    child.stderr!.on("data", (b) => (output += b));
    child.once("exit", (code) => {
      if (code === 75 && !stopping) startSupervised(port);
    });
  }

  async function health(): Promise<Record<string, any> | null> {
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
      return r.ok ? ((await r.json()) as Record<string, any>) : null;
    } catch {
      return null;
    }
  }

  /** 恢复完、还在自检的时候别的测试也在抢电脑：给足时间，真起不来的有 output 说明 */
  async function waitBoot(previous?: string): Promise<Record<string, any>> {
    const t = Date.now();
    while (Date.now() - t < 150_000) {
      const h = await health();
      if (h?.boot && h.boot !== previous) return h;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`board did not come back\n${output.slice(-6000)}`);
  }

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wuliu-recovery-http-"));
    const pglite = join(dir, "home", "pglite");
    mkdirSync(dirname(pglite), { recursive: true });
    // A board with 2 orders and one daily backup of them…
    const client = new PGlite(pglite);
    await client.waitReady;
    const db = drizzle({ client, schema }) as unknown as AppDb;
    await applyMigrations(db);
    await createOrder(db, { platform: "淘宝", orderNo: "REC-1", currency: "CNY", amount: "1" });
    await createOrder(db, { platform: "淘宝", orderNo: "REC-2", currency: "CNY", amount: "2" });
    const dump = await client.dumpDataDir("gzip");
    mkdirSync(join(dir, "home", "backups"), { recursive: true });
    writeFileSync(
      join(dir, "home", "backups", "pglite-2026-12-06T01-00-00-000Z.tar.gz"),
      Buffer.from(await dump.arrayBuffer()),
    );
    await client.close();
    // …then the database gets damaged.
    writeFileSync(join(pglite, "global", "pg_control"), Buffer.alloc(8192, 7));

    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    startSupervised(port);
    await waitBoot();
  }, 240_000);

  afterAll(async () => {
    stopping = true;
    await stopProcessTree(child);
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts in 恢复模式 instead of crashing", async () => {
    const h = await health();
    expect(h).toMatchObject({ ok: true, recovery: true });
    const orders = await call("GET", "/api/orders");
    expect(orders.status).toBe(503);
    expect(orders.json.code).toBe("recovery");
    const rec = await call("GET", "/api/recovery");
    expect(rec.json.recovery.kind).toBe("open_failed");
    expect(rec.json.canRestart).toBe(true);
    expect(rec.json.snapshots.map((s: { id: string }) => s.id)).toEqual(["auto/pglite-2026-12-06T01-00-00-000Z.tar.gz"]);
    const bad = await call("POST", "/api/recovery/restore", { id: "auto/../../etc/passwd" });
    expect(bad.status).toBe(404);
  });

  it("choosing a backup restarts the board with the data back", async () => {
    const before = (await health())!.boot as string;
    const r = await call("POST", "/api/recovery/restore", { id: "auto/pglite-2026-12-06T01-00-00-000Z.tar.gz" });
    expect(r.status).toBe(200);
    expect(r.json.restarting).toBe(true);
    const h = await waitBoot(before);
    expect(h.recovery).toBeUndefined();
    const orders = await call("GET", "/api/orders");
    expect(orders.status).toBe(200);
    const list = (orders.json.orders ?? orders.json) as { orderNo: string }[];
    expect(list.map((o) => o.orderNo).sort()).toEqual(["REC-1", "REC-2"]);
    const b = await call("GET", "/api/backups");
    expect(b.json.last).toMatchObject({ ok: true, orders: 2 });
    expect(b.json.check).toMatchObject({ ok: true, orders: 2 });
    // The damaged folder is kept, not deleted.
    expect(readdirSync(join(dir, "home"))).toContain("pglite.before-restore");
    // First start of this version on this data: an upgrade backup was taken.
    expect(b.json.snapshots.some((s: { kind: string }) => s.kind === "upgrade")).toBe(true);
    expect(b.json.upgrades[0]).toMatchObject({ from: null });
  }, 240_000);

  it("a restore chosen in 设置 snapshots the current data first and restarts", async () => {
    await call("POST", "/api/orders", { platform: "淘宝", orderNo: "REC-3", currency: "CNY", amount: "3" });
    const before = (await health())!.boot as string;
    const r = await call("POST", "/api/backups/restore", { id: "auto/pglite-2026-12-06T01-00-00-000Z.tar.gz" });
    expect(r.status).toBe(200);
    expect(r.json.restarting).toBe(true);
    await waitBoot(before);
    const b = await call("GET", "/api/backups");
    expect(b.json.last).toMatchObject({ ok: true, orders: 2 });
    const safety = b.json.snapshots.find((s: { kind: string }) => s.kind === "before-restore");
    expect(safety).toBeTruthy();
    // …and that one has REC-3: undo.
    const before2 = (await health())!.boot as string;
    await call("POST", "/api/backups/restore", { id: safety.id });
    await waitBoot(before2);
    const after = await call("GET", "/api/backups");
    expect(after.json.last).toMatchObject({ ok: true, orders: 3 });
    expect(starts).toBe(4);
    const logs = readdirSync(join(dir, "home", "logs")).map((n) => readFileSync(join(dir, "home", "logs", n), "utf8")).join("");
    expect(logs).toContain("[恢复模式]");
    expect(logs).toContain("[restore] 已恢复到备份");
    expect(logs).toContain("[自检] 数据库正常");
  }, 150_000);

  it("备份密码: set on the page, encrypted backup, password changed, the old one restores it", async () => {
    const short = await call("PUT", "/api/backups/password", { password: "short" });
    expect(short.status).toBe(400);
    const set = await call("PUT", "/api/backups/password", { password: "first-backup-pw" });
    expect(set.status).toBe(200);
    expect(set.json.encryption).toMatchObject({ on: true, fromEnv: false });
    expect(JSON.stringify(set.json)).not.toContain("first-backup-pw");

    const made = await call("POST", "/api/ops/backup", {});
    expect(made.json.ok).toBe(true);
    let b = await call("GET", "/api/backups");
    const enc = b.json.snapshots.find((s: { id: string; encrypted: boolean }) => s.id.startsWith("auto/") && s.encrypted);
    expect(enc?.name).toMatch(/\.tar\.gz\.enc$/);

    await call("POST", "/api/orders", { platform: "淘宝", orderNo: "REC-4", currency: "CNY", amount: "4" });
    expect((await call("PUT", "/api/backups/password", { password: "second-backup-pw" })).status).toBe(200);

    const needed = await call("POST", "/api/backups/restore", { id: enc.id });
    expect(needed.status).toBe(400);
    expect(needed.json.code).toBe("password_needed");
    const wrong = await call("POST", "/api/backups/restore", { id: enc.id, password: "not-it-at-all" });
    expect(wrong.json.code).toBe("wrong_password");

    const before = (await health())!.boot as string;
    const r = await call("POST", "/api/backups/restore", { id: enc.id, password: "first-backup-pw" });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).not.toContain("first-backup-pw");
    await waitBoot(before);
    b = await call("GET", "/api/backups");
    expect(b.json.last).toMatchObject({ ok: true, orders: 3 });
    expect(readdirSync(join(dir, "home"))).not.toContain("restore-pending.json");

    const off = await call("DELETE", "/api/backups/password");
    expect(off.json.encryption.on).toBe(false);
    const logs = readdirSync(join(dir, "home", "logs")).map((n) => readFileSync(join(dir, "home", "logs", n), "utf8")).join("");
    expect(logs).not.toContain("first-backup-pw");
    expect(logs).not.toContain("second-backup-pw");
  }, 150_000);
});
