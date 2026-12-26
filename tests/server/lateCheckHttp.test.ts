/**
 * v3.9.1 完整自检挪到页面打开之后（机械硬盘上每天第一次要好几秒）。
 * 好的数据：先打开，再查完，这时才开始自动备份。
 * 坏的数据：打开后几秒内查出来，换到恢复模式；坏数据不能被拿去做备份，把好的备份顶掉。
 */
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import * as schema from "../../server/db/schema.ts";
import type { AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { quickCheck } from "../../server/services/dbCheck.ts";
import { createOrder } from "../../server/services/orders.ts";
import { freePort, projectRoot, spawnTestServer, stopProcessTree, testServerEnv } from "./helpers/testServer.ts";

describe("打开页面以后再查完每张表", () => {
  let dir = "";
  let child: ChildProcess | null = null;
  let output = "";
  afterEach(async () => {
    await stopProcessTree(child);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  /** 一份上次就用这个版本打开过的数据；`damage`：这张表的文件写坏。 */
  async function prepare(damage?: string) {
    dir = mkdtempSync(join(tmpdir(), "wuliu-late-check-"));
    output = "";
    const pglite = join(dir, "pglite");
    mkdirSync(pglite, { recursive: true });
    const client = new PGlite(pglite);
    await client.waitReady;
    const db = drizzle({ client, schema }) as unknown as AppDb;
    await applyMigrations(db);
    await createOrder(db, { platform: "淘宝", orderNo: "LATE-1", currency: "CNY", amount: "1" });
    await client.query("INSERT INTO fx_rates (day, source, rates, fetched_at) VALUES ('2026-12-01', 'test', '{}', now())");
    expect((await quickCheck(db)).ok).toBe(true);
    const path = damage ? (await client.query<{ p: string }>("SELECT pg_relation_filepath($1) AS p", [damage])).rows[0]!.p : "";
    await client.close();
    if (path) writeFileSync(join(pglite, path), Buffer.alloc(8192, 7));
    const { version } = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
    writeFileSync(join(dir, "data-version.json"), JSON.stringify({ version, updatedAt: "2026-12-01T00:00:00Z", history: [] }));
  }

  async function start(): Promise<string> {
    const port = await freePort();
    child = spawnTestServer(testServerEnv(dir, port, { TRACK_PROVIDER: "mock", BACKUP_INTERVAL_HOURS: "24", BACKUP_AUTO: undefined }));
    child.stdout!.on("data", (b) => (output += b));
    child.stderr!.on("data", (b) => (output += b));
    const base = `http://127.0.0.1:${port}`;
    await until(async () => (await fetch(`${base}/api/health`).catch(() => null))?.ok === true);
    return base;
  }

  async function until(ok: () => boolean | Promise<boolean>) {
    for (const t = Date.now(); Date.now() - t < 60_000; ) {
      if (await ok()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`等不到\n${output.slice(-2000)}`);
  }

  const get = async (url: string) => {
    const r = await fetch(url);
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };

  it("好的数据：先打开，几秒后查完，设置页看得到结果", async () => {
    await prepare();
    const base = await start();
    expect(output).toContain("要紧的表正常，其余的打开后接着查");
    expect((await get(`${base}/api/backups`)).json.check).toBeNull();
    expect((await get(`${base}/api/orders`)).status).toBe(200);
    await until(() => output.includes("张表都查完了"));
    expect((await get(`${base}/api/backups`)).json.check).toMatchObject({ ok: true, orders: 1, problems: [] });
    expect((await get(`${base}/api/orders`)).status).toBe(200);
  }, 90_000);

  it("有一张表坏了：先能打开，查出来就换到恢复模式，没有拿坏数据做备份", async () => {
    await prepare("fx_rates");
    const base = await start();
    expect((await get(`${base}/api/health`)).json.recovery).toBeUndefined();
    await until(async () => (await get(`${base}/api/health`)).json.recovery === true);
    const orders = await get(`${base}/api/orders`);
    expect(orders.status).toBe(503);
    expect(orders.json.code).toBe("recovery");
    const { recovery } = (await get(`${base}/api/recovery`)).json;
    expect(recovery.kind).toBe("check_failed");
    expect(recovery.detail[0]).toContain("fx_rates：读不出来");
    let made: string[] = [];
    try {
      made = readdirSync(join(dir, "backups"));
    } catch {
      /* 没建过备份文件夹 */
    }
    expect(made).toEqual([]);
  }, 90_000);
});
