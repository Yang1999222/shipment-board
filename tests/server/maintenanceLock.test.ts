import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  acquireDataDirLock,
  DataDirLockError,
  readDataDirLock,
  releaseDataDirLock,
} from "../../server/db/dataDirLock.ts";
import {
  freezeWrites,
  isWriteFrozen,
  readWriteFreeze,
  unfreezeWrites,
} from "../../server/services/writeFreeze.ts";

describe("PGlite dataDir maintenance lock", () => {
  it("blocks maintenance while runtime lock is held", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-lock-"));
    try {
      acquireDataDirLock(dir, { mode: "runtime", owner: "api-test" });
      expect(readDataDirLock(dir)?.mode).toBe("runtime");
      expect(() =>
        acquireDataDirLock(dir, {
          mode: "maintenance",
          owner: "db:backup",
        }),
      ).toThrow(DataDirLockError);
      releaseDataDirLock(dir, { force: true });
      const maint = acquireDataDirLock(dir, {
        mode: "maintenance",
        owner: "db:backup",
      });
      expect(maint.mode).toBe("maintenance");
      releaseDataDirLock(dir, { force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows force steal when requested", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-lock-force-"));
    try {
      acquireDataDirLock(dir, { mode: "runtime", owner: "api-test" });
      const stolen = acquireDataDirLock(dir, {
        mode: "maintenance",
        owner: "db:migrate",
        force: true,
      });
      expect(stolen.owner).toBe("db:migrate");
      releaseDataDirLock(dir, { force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("v3.1 几个程序同时启动，只有一个拿得到数据库", () => {
  const run = (dir: string, module: string) =>
    new Promise<string>((done) => {
      const code = `
        const { acquireDataDirLock } = await import(${JSON.stringify(pathToFileURL(resolve(module)).href)});
        await new Promise((r) => setTimeout(r, Math.max(0, Number(process.argv[1]) - Date.now())));
        try { acquireDataDirLock(${JSON.stringify(dir)}, { mode: "runtime", owner: "api" }); console.log("got"); await new Promise((r) => setTimeout(r, 1500)); }
        catch (e) { console.log(e.code); }`;
      execFile(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", code, String(startAt)], (_err, out) => done(out.trim()));
    });
  let startAt = 0;

  it.each(["server/db/dataDirLock.ts", "scripts/lib/dataDirLock.mjs"])("%s", async (module) => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-race-"));
    try {
      for (const stale of [false, true]) {
        if (stale) writeFileSync(`${dir}.lock.json`, JSON.stringify({ mode: "runtime", pid: 2 ** 30, owner: "api", acquiredAt: "", hostname: "" }));
        startAt = Date.now() + 1200;
        const out = await Promise.all(Array.from({ length: 5 }, () => run(dir, module)));
        expect(out.sort()).toEqual(["data_dir_busy", "data_dir_busy", "data_dir_busy", "data_dir_busy", "got"]);
        rmSync(`${dir}.lock.json`, { force: true });
      }
      expect(readdirSync(tmpdir()).filter((n) => n.startsWith(basename(dir)) && n !== basename(dir))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("退出时只放自己的锁，不删别人的", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-other-"));
    try {
      writeFileSync(`${dir}.lock.json`, JSON.stringify({ mode: "runtime", pid: process.ppid, owner: "api", acquiredAt: "", hostname: "" }));
      expect(() => releaseDataDirLock(dir)).toThrow(DataDirLockError);
      expect(readDataDirLock(dir)?.pid).toBe(process.ppid);
    } finally {
      rmSync(`${dir}.lock.json`, { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("write freeze gate", () => {
  it("freezes and clears via sibling freeze file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pglite-freeze-"));
    try {
      expect(isWriteFrozen(dir)).toBe(false);
      freezeWrites({ reason: "t15_drill", frozenBy: "test" }, dir);
      expect(isWriteFrozen(dir)).toBe(true);
      expect(readWriteFreeze(dir)?.reason).toBe("t15_drill");
      expect(unfreezeWrites(dir)).toBe(true);
      expect(isWriteFrozen(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(`${dir}.write-freeze.json`, { force: true });
    }
  });
});
