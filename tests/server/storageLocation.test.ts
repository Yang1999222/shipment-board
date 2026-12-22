/**
 * 数据存放位置：校验、保存、下次启动时搬移（真数据库）、失败回退、.env 优先。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../../server/db/schema.ts";
import type { AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder, listOrders } from "../../server/services/orders.ts";
import {
  DEFAULT_HOME,
  applyStorageLocation,
  checkFolder,
  looksLikeCloudFolder,
  readStorageLocation,
  resetStorageLocationForTests,
  saveStorageLocation,
  storagePayload,
} from "../../server/storageLocation.ts";

const KEYS = ["PGLITE_DATA_DIR", "APP_SETTINGS_PATH", "PROVIDER_SETTINGS_PATH", "BACKUP_DIR"];
let tmp: string;

/** A fresh process: no paths set by an earlier start. */
function restart() {
  for (const k of KEYS) vi.stubEnv(k, "");
  resetStorageLocationForTests();
}

function pointer(obj: unknown) {
  writeFileSync(join(tmp, "pointer.json"), JSON.stringify(obj));
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "storage-loc-"));
  vi.stubEnv("STORAGE_LOCATION_PATH", join(tmp, "pointer.json"));
  for (const k of KEYS) vi.stubEnv(k, "");
  resetStorageLocationForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetStorageLocationForTests();
  // 每个用例都建一个临时文件夹（里面可能有整个数据库的副本）：用完删掉，不然全量跑一次就留下约 1 GB。
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe("checkFolder", () => {
  it("accepts an absolute writable folder and creates it", () => {
    const r = checkFolder(join(tmp, "新建", "数据"), "数据文件夹");
    expect(r).toMatchObject({ ok: true, cloud: false });
    expect(existsSync(join(tmp, "新建", "数据"))).toBe(true);
    // Quotes from「复制为路径」are stripped.
    expect(checkFolder(`"${join(tmp, "q")}"`, "x")).toMatchObject({ ok: true });
  });

  it("refuses relative, root, system, project, control-char and non-string paths", () => {
    expect(checkFolder("data/x", "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("完整路径") });
    expect(checkFolder("/", "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("根目录") });
    const system = process.platform === "win32" ? "C:\\Windows\\board" : "/etc/board";
    expect(checkFolder(system, "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("系统") });
    expect(checkFolder(resolve("server", "x"), "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("项目文件夹以外") });
    expect(checkFolder(DEFAULT_HOME, "数据文件夹")).toMatchObject({ ok: false });
    expect(checkFolder(`${tmp}/a\nb`, "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("字符") });
    expect(checkFolder(42, "数据文件夹")).toMatchObject({ ok: false });
    expect(checkFolder("   ", "数据文件夹")).toMatchObject({ ok: false });
  });

  // chmod does not stop writes on Windows; the CI Windows job covers the Windows paths below.
  it.skipIf(process.platform === "win32")("refuses a folder it cannot write", () => {
    if (process.getuid?.() === 0) return; // root can write anywhere
    const ro = join(tmp, "ro");
    mkdirSync(ro);
    chmodSync(ro, 0o500);
    expect(checkFolder(join(ro, "sub"), "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("权限") });
    chmodSync(ro, 0o700);
  });

  it.runIf(process.platform === "win32")("Windows: drive roots, system folders, case-insensitive paths", () => {
    for (const root of ["C:\\", "D:\\", "d:/"]) {
      expect(checkFolder(root, "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("根目录") });
    }
    for (const sys of ["C:\\Windows\\x", "c:\\program files\\x", "C:\\Program Files (x86)\\x", "C:\\ProgramData\\x"]) {
      expect(checkFolder(sys, "数据文件夹")).toMatchObject({ ok: false, message: expect.stringContaining("系统") });
    }
    // Pasted with「复制为路径」quotes and a different case: same folder as the current one.
    const a = join(tmp, "Win");
    pointer({ dataDir: a });
    saveStorageLocation({ dataDir: join(tmp, "Other") });
    expect(saveStorageLocation({ dataDir: `"${a.toUpperCase()}"` })).toMatchObject({ ok: true, restartNeeded: false });
  });

  it("recognises cloud drive folders", () => {
    for (const p of ["C:\\Users\\me\\OneDrive\\看板", "D:/BaiduNetdiskWorkspace/x", "D:\\坚果云\\x", "/Users/me/Library/Mobile Documents/iCloud~x", "/home/me/Dropbox/x"]) {
      expect(looksLikeCloudFolder(p)).toBe(true);
    }
    expect(looksLikeCloudFolder("D:\\物流看板数据")).toBe(false);
  });
});

describe("saveStorageLocation", () => {
  it("records a pending move for the data folder; backup folder applies at once", () => {
    const a = join(tmp, "A");
    pointer({ dataDir: a });
    const b = join(tmp, "B");
    const r = saveStorageLocation({ dataDir: b, backupDir: join(tmp, "bk") });
    expect(r).toMatchObject({ ok: true, restartNeeded: true });
    const loc = readStorageLocation();
    expect(loc).toMatchObject({ dataDir: b, backupDir: join(tmp, "bk"), pendingMove: { from: a, to: b } });
    expect(process.env.BACKUP_DIR).toBe(join(tmp, "bk"));
    // The running database does not move until the restart.
    expect(process.env.PGLITE_DATA_DIR || "").toBe("");
  });

  it("choosing the old folder again cancels the pending move", () => {
    const a = join(tmp, "A");
    pointer({ dataDir: a });
    saveStorageLocation({ dataDir: join(tmp, "B") });
    const r = saveStorageLocation({ dataDir: a });
    expect(r).toMatchObject({ ok: true, restartNeeded: false, message: expect.stringContaining("取消") });
    expect(readStorageLocation().pendingMove).toBeNull();
  });

  it("asks before a cloud folder or a folder that already has a database", () => {
    pointer({ dataDir: join(tmp, "A") });
    const cloud = join(tmp, "OneDrive", "board");
    expect(saveStorageLocation({ dataDir: cloud })).toMatchObject({ ok: false, code: "cloud" });
    expect(saveStorageLocation({ dataDir: cloud, acceptCloud: true })).toMatchObject({ ok: true });

    const other = join(tmp, "Other");
    mkdirSync(join(other, "pglite"), { recursive: true });
    writeFileSync(join(other, "pglite", "PG_VERSION"), "17");
    expect(saveStorageLocation({ dataDir: other })).toMatchObject({ ok: false, code: "has_data" });
    expect(saveStorageLocation({ dataDir: other, useExisting: true })).toMatchObject({
      ok: true,
      message: expect.stringContaining("已有的数据"),
    });
  });

  it("a cloud backup folder is fine and says so; backup inside the database is refused", () => {
    pointer({ dataDir: join(tmp, "A") });
    expect(saveStorageLocation({ backupDir: join(tmp, "A", "pglite", "bk") })).toMatchObject({ ok: false });
    expect(saveStorageLocation({ backupDir: join(tmp, "OneDrive", "备份") })).toMatchObject({
      ok: true,
      restartNeeded: false,
      message: "备份文件夹在网盘里，备份会自动同步到云端；备份文件夹已生效",
    });
    // While a data move waits for the restart, the backup message says both.
    saveStorageLocation({ dataDir: join(tmp, "B") });
    expect(saveStorageLocation({ backupDir: join(tmp, "bk2") })).toMatchObject({
      ok: true,
      message: "备份文件夹已生效；数据文件夹的搬移还要重启看板后才进行",
    });
    expect(saveStorageLocation({ backupDir: join(tmp, "B", "pglite", "bk") })).toMatchObject({ ok: false });
  });

  it(".env wins: the page cannot change a variable set there", () => {
    vi.stubEnv("PGLITE_DATA_DIR", join(tmp, "env-db"));
    vi.stubEnv("BACKUP_DIR", join(tmp, "env-bk"));
    resetStorageLocationForTests();
    expect(saveStorageLocation({ dataDir: join(tmp, "B") })).toMatchObject({ ok: false, code: "env" });
    expect(saveStorageLocation({ backupDir: join(tmp, "C") })).toMatchObject({ ok: false, code: "env" });
    const p = storagePayload(join(tmp, "env-db"), join(tmp, "env-bk"));
    expect(p.dataDir.source).toBe("env");
    expect(p.backupDir.source).toBe("env");
  });
});

describe("applyStorageLocation (startup)", () => {
  it("moves a real database with its orders, copies settings, keeps the old files", async () => {
    const a = join(tmp, "A");
    const b = join(tmp, "B");
    // A board that has been used: database + settings in A.
    mkdirSync(a, { recursive: true });
    const client = new PGlite(join(a, "pglite"));
    await client.waitReady;
    const db = drizzle({ client, schema }) as unknown as AppDb;
    await applyMigrations(db);
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: "MOVE-1", currency: "JPY", amount: "1000" });
    await createOrder(db, { platform: "淘宝", orderNo: "MOVE-2", currency: "CNY", amount: "9.9" });
    await client.close();
    writeFileSync(join(a, "app-settings.json"), JSON.stringify({ setupDone: true, mail: { user: "me@qq.com" } }));
    writeFileSync(join(a, "provider-settings.json"), JSON.stringify({ active: "mock" }));
    writeFileSync(join(a, "data-version.json"), JSON.stringify({ version: "1.2.0", history: [] }));
    writeFileSync(join(a, "secret.key"), `${"cd".repeat(32)}\n`);
    writeFileSync(join(a, "task-sync.json"), JSON.stringify({ feishu: { mark: 7 } }));

    pointer({ dataDir: a });
    expect(saveStorageLocation({ dataDir: b })).toMatchObject({ ok: true, restartNeeded: true });

    // "Restart": fresh process state, then startup applies the move.
    restart();
    const r = applyStorageLocation();
    expect(r.moved).toMatchObject({ ok: true, from: a, to: b });
    expect(r.moved?.message).toContain("数据库");
    expect(process.env.PGLITE_DATA_DIR).toBe(join(b, "pglite"));
    expect(process.env.APP_SETTINGS_PATH).toBe(join(b, "app-settings.json"));
    expect(process.env.PROVIDER_SETTINGS_PATH).toBe(join(b, "provider-settings.json"));
    expect(process.env.BACKUP_DIR).toBe(join(b, "backups"));
    expect(readStorageLocation()).toMatchObject({ dataDir: b, pendingMove: null, lastMove: { ok: true } });
    expect(JSON.parse(readFileSync(join(b, "app-settings.json"), "utf8")).mail.user).toBe("me@qq.com");
    // v2.27.0 设置页授权码的加密钥匙跟着设置文件走
    expect(readFileSync(join(b, "secret.key"), "utf8").trim()).toBe("cd".repeat(32));
    // 待办对接的同步序号跟着走，搬家后不会被当成恢复过旧备份
    expect(JSON.parse(readFileSync(join(b, "task-sync.json"), "utf8")).feishu.mark).toBe(7);
    // The version record travels with the database (no needless 升级前 backup after a move).
    expect(JSON.parse(readFileSync(join(b, "data-version.json"), "utf8")).version).toBe("1.2.0");
    // Old files untouched, with a note.
    expect(existsSync(join(a, "pglite", "PG_VERSION"))).toBe(true);
    expect(readFileSync(join(a, "数据已搬走.txt"), "utf8")).toContain(b);
    expect(readdirSync(b).some((n) => n.endsWith(".moving"))).toBe(false);

    // The moved database opens with the orders.
    const moved = new PGlite(join(b, "pglite"));
    await moved.waitReady;
    const mdb = drizzle({ client: moved, schema }) as unknown as AppDb;
    await applyMigrations(mdb);
    expect((await listOrders(mdb)).map((o) => o.orderNo).sort()).toEqual(["MOVE-1", "MOVE-2"]);
    await moved.close();

    // Next start: nothing to move, same paths.
    restart();
    expect(applyStorageLocation().moved).toBeNull();
    expect(process.env.PGLITE_DATA_DIR).toBe(join(b, "pglite"));

    // Going back to A would show the stale pre-move copy: the warning says so.
    expect(saveStorageLocation({ dataDir: a })).toMatchObject({
      ok: false,
      code: "has_data",
      message: expect.stringContaining("搬走前留下的旧数据"),
    });
  }, 60_000);

  it("refuses to move while another board holds the old database, and stays put", () => {
    const a = join(tmp, "A");
    const b = join(tmp, "B");
    mkdirSync(join(a, "pglite"), { recursive: true });
    writeFileSync(join(a, "pglite", "PG_VERSION"), "17");
    let child: ChildProcess | null = null;
    try {
      child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
      writeFileSync(join(a, "pglite.lock.json"), JSON.stringify({ pid: child.pid, mode: "runtime" }));
      pointer({ dataDir: b, pendingMove: { from: a, to: b, requestedAt: new Date().toISOString() } });
      const r = applyStorageLocation();
      expect(r.moved).toMatchObject({ ok: false, message: expect.stringContaining("占用") });
      expect(readStorageLocation()).toMatchObject({ dataDir: a, pendingMove: null, lastMove: { ok: false } });
      expect(process.env.PGLITE_DATA_DIR).toBe(join(a, "pglite"));
      expect(existsSync(join(b, "pglite"))).toBe(false);
    } finally {
      child?.kill();
    }
  });

  it("a damaged pointer file means defaults, never a crash", () => {
    writeFileSync(join(tmp, "pointer.json"), "{oops");
    expect(applyStorageLocation()).toMatchObject({ home: DEFAULT_HOME, moved: null });
    expect(process.env.PGLITE_DATA_DIR || "").toBe("");
  });

  it("variables from .env are never overwritten", () => {
    vi.stubEnv("PGLITE_DATA_DIR", join(tmp, "env-db"));
    resetStorageLocationForTests();
    pointer({ dataDir: join(tmp, "A") });
    applyStorageLocation();
    expect(process.env.PGLITE_DATA_DIR).toBe(join(tmp, "env-db"));
    expect(process.env.APP_SETTINGS_PATH).toBe(join(tmp, "A", "app-settings.json"));
  });
});
