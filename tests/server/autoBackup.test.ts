/**
 * 方案 16: the API snapshots the live PGlite (dumpDataDir) into BACKUP_DIR,
 * keeps the newest BACKUP_KEEP, and a snapshot restores into a working DB.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupIntervalHours,
  checkBackupFile,
  listBackups,
  runBackup,
} from "../../server/services/autoBackup.ts";

describe("auto backup", () => {
  let dir: string;
  let client: PGlite;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "autobackup-"));
    client = new PGlite();
    await client.exec("create table orders(id int); insert into orders values (1),(2);");
  });

  afterAll(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes a snapshot that restores, while the DB stays usable", async () => {
    const result = await runBackup(client, { dir, keep: 14 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.name).toMatch(/^pglite-.+\.tar\.gz$/);
    expect(readdirSync(dir).some((n) => n.startsWith("."))).toBe(false);

    await client.exec("insert into orders values (3)"); // still writable
    const restored = new PGlite({
      loadDataDir: new Blob([readFileSync(join(dir, result.file.name))]),
    });
    const { rows } = await restored.query<{ n: number }>("select count(*)::int as n from orders");
    expect(rows[0]?.n).toBe(2);
    await restored.close();
  });

  it("v3.1：数据库被两个程序同时开过、日志写坏了，备份照样能打开", async () => {
    const live = join(dir, "twin");
    const a = new PGlite(live);
    await a.exec("create table orders(id int)");
    await a.close();
    const [one, two] = [new PGlite(live), new PGlite(live)];
    await Promise.all([one.waitReady, two.waitReady]);
    await Promise.all([one.exec("create table m(x int)"), two.exec("create table m(x int)")]);
    await two.close(); // 第二个发现端口被占，自己退出
    await one.exec("insert into orders select generate_series(1, 2000)");
    const out = join(dir, "twin-out");
    const result = await runBackup(one, { dir: out, keep: 14 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await checkBackupFile(join(out, result.file.name), null)).toBeNull();
    await one.close();
  });

  it("v3.1：打不开的备份不算成功，不留下，也不删旧的", async () => {
    const out = join(dir, "broken-out");
    expect((await runBackup(client, { dir: out, keep: 1 })).ok).toBe(true);
    const before = readdirSync(out);
    const spy = vi.spyOn(client, "dumpDataDir").mockResolvedValue(new File([new Uint8Array(2048)], "x.tar") as never);
    try {
      const result = await runBackup(client, { dir: out, keep: 1 });
      expect(result).toMatchObject({ ok: false });
      expect((result as { message: string }).message).toContain("打不开");
    } finally {
      spy.mockRestore();
    }
    expect(readdirSync(out)).toEqual(before);
  });

  it("v2.17.3：PGlite 只导出不压缩的 tar，gzip 在 Node 里做；文件仍是标准 gzip", async () => {
    const spy = vi.spyOn(client, "dumpDataDir");
    try {
      const result = await runBackup(client, { dir, keep: 14 });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(spy).toHaveBeenCalledWith("none");
      expect(spy).not.toHaveBeenCalledWith("gzip");
      const bytes = readFileSync(join(dir, result.file.name));
      expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps only the newest N and ignores other files", async () => {
    writeFileSync(join(dir, "notes.txt"), "keep me");
    for (let i = 0; i < 3; i++) {
      const name = `pglite-2020-01-0${i + 1}T00-00-00-000Z.tar.gz`;
      writeFileSync(join(dir, name), "old");
      const t = new Date(Date.UTC(2020, 0, i + 1));
      utimesSync(join(dir, name), t, t);
    }
    const result = await runBackup(client, { dir, keep: 2 });
    expect(result.ok).toBe(true);
    const left = listBackups(dir).map((f) => f.name);
    expect(left).toHaveLength(2);
    expect(left).not.toContain("pglite-2020-01-01T00-00-00-000Z.tar.gz");
    expect(readdirSync(dir)).toContain("notes.txt");
  });

  it("runs one backup at a time", async () => {
    const [a, b] = await Promise.all([runBackup(client, { dir }), runBackup(client, { dir })]);
    expect(a).toBe(b);
  });

  it("BACKUP_INTERVAL_HOURS: default 24, 0 = off", () => {
    const prev = process.env.BACKUP_INTERVAL_HOURS;
    try {
      delete process.env.BACKUP_INTERVAL_HOURS;
      expect(backupIntervalHours()).toBe(24);
      process.env.BACKUP_INTERVAL_HOURS = "0";
      expect(backupIntervalHours()).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.BACKUP_INTERVAL_HOURS;
      else process.env.BACKUP_INTERVAL_HOURS = prev;
    }
  });
});
