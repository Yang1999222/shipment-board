import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  const PROCS = 6;
  const ROUNDS = 150;
  /** 每个程序跑很多轮，每轮大家在同一毫秒抢同一把锁；抢到的一直占着，等全部跑完才退出。 */
  const code = (module: string, base: string) => `
    const { acquireDataDirLock } = await import(${JSON.stringify(pathToFileURL(resolve(module)).href)});
    console.log("ready");
    process.stdin.once("data", (b) => {
      const start = Number(b), got = [], other = [];
      for (let r = 0; r < ${ROUNDS}; r++) {
        while (Date.now() < start + r * 10);
        try { acquireDataDirLock(${JSON.stringify(base)} + "/" + r, { mode: "runtime", owner: "api" }); got.push(r); }
        catch (e) { if (e.code !== "data_dir_busy") other.push(String(e)); }
      }
      console.log(JSON.stringify({ got, other }));
    });`;
  async function race(module: string, base: string): Promise<{ got: number[]; other: string[] }[]> {
    const kids = Array.from({ length: PROCS }, () => spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", code(module, base)], { stdio: ["pipe", "pipe", "inherit"] }));
    const line = (k: (typeof kids)[number]) => new Promise<string>((ok, bad) => {
      let text = "";
      k.once("exit", () => bad(new Error("抢锁的程序提前退出了")));
      k.stdout.on("data", (b) => (text += b).endsWith("\n") && ok(text.trim()));
    });
    try {
      await Promise.all(kids.map(line));
      const results = kids.map(line);
      const start = String(Date.now() + 200);
      for (const k of kids) k.stdin.write(start);
      return (await Promise.all(results)).map((x) => JSON.parse(x) as { got: number[]; other: string[] });
    } finally {
      for (const k of kids) k.removeAllListeners("exit").kill();
    }
  }
  const deadLock = (n: number) => JSON.stringify({ mode: "runtime", pid: 2 ** 30, owner: "api", acquiredAt: String(n), hostname: "" });

  it.each([
    ["server/db/dataDirLock.ts", "没有锁"],
    ["server/db/dataDirLock.ts", "上次没正常关，留着旧锁"],
    ["scripts/lib/dataDirLock.mjs", "没有锁"],
    ["scripts/lib/dataDirLock.mjs", "上次没正常关，留着旧锁"],
  ])("%s：%s", async (module, how) => {
    const base = mkdtempSync(join(tmpdir(), "pglite-race-"));
    try {
      if (how !== "没有锁") for (let r = 0; r < ROUNDS; r++) writeFileSync(join(base, `${r}.lock.json`), deadLock(r));
      const out = await race(module, base);
      const winners = Array.from({ length: ROUNDS }, (_, r) => out.filter((x) => x.got.includes(r)).length);
      expect(out.flatMap((x) => x.other)).toEqual([]);
      expect(winners).toEqual(Array(ROUNDS).fill(1));
      expect(readdirSync(base).filter((n) => !/^\d+\.lock\.json$/.test(n))).toEqual([]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("清旧锁的那个程序也中途退出了、锁的内容坏了：照样能打开，不留多余文件", () => {
    const base = mkdtempSync(join(tmpdir(), "pglite-claim-"));
    const [dir, broken] = [join(base, "db"), join(base, "bad")];
    const lock = `${dir}.lock.json`;
    const claimOf = (text: string) => `${lock}.${createHash("sha256").update(text).digest("hex").slice(0, 16)}.claim`;
    try {
      writeFileSync(lock, deadLock(1));
      writeFileSync(claimOf(deadLock(1)), deadLock(2));
      writeFileSync(claimOf(deadLock(2)), deadLock(3));
      expect(acquireDataDirLock(dir, { mode: "runtime", owner: "api" }).pid).toBe(process.pid);
      writeFileSync(`${broken}.lock.json`, "{");
      utimesSync(`${broken}.lock.json`, new Date(0), new Date(0));
      expect(acquireDataDirLock(broken, { mode: "runtime", owner: "api" }).pid).toBe(process.pid);
      expect(readdirSync(base).sort()).toEqual(["bad.lock.json", "db.lock.json"]);
      expect(releaseDataDirLock(dir)).toBe(true);
      writeFileSync(lock, deadLock(4));
      expect(releaseDataDirLock(dir)).toBe(false);
      expect(readDataDirLock(dir)?.pid).toBe(2 ** 30);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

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
