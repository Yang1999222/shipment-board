import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { removeSync } from "../../scripts/lib/files.mjs";
import { ownerAlive, type LockOwner } from "../../scripts/lib/lockOwner.mjs";
import * as script from "../../scripts/lib/dataDirLock.mjs";
import * as server from "../../server/db/dataDirLock.ts";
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

/** 不是看板的一个程序，开着不动 */
const notBoard = () => (process.platform === "win32" ? spawn("ping", ["-n", "60", "127.0.0.1"], { stdio: "ignore" }) : spawn("sleep", ["60"], { stdio: "ignore" }));
const lockOf = (pid: number, minutesAgo: number) => JSON.stringify({ mode: "runtime", pid, owner: "api", acquiredAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), hostname: "" });

describe("v3.11.0 关机时留下的旧锁，编号给了别的程序", () => {
  const at = Date.now() - 8 * 3_600_000;
  const lock = { pid: process.ppid, acquiredAt: new Date(at).toISOString() };
  const is = (name: string, startedAt: number) => (): LockOwner => ({ name, startedAt });
  it.each<[string, boolean, () => LockOwner | null]>([
    ["不是 node 的，不是它", false, is("conhost", at + 3_600_000)],
    ["不是 node，查不到什么时候启动的，也不是它", false, is("svchost", NaN)],
    ["node，写锁之前启动的，是它", true, is("node", at - 3_000)],
    ["node，写锁以后很久才启动的，不是它", false, is("C:\\nodejs\\node.exe server.mjs", at + 3_600_000)],
    ["node，前后差几分钟（电脑对过时），当它还在", true, is("node", at + 5 * 60_000)],
    ["node，查不到什么时候启动的，当它还在", true, is("node", NaN)],
    ["什么都查不出来，当它还在", true, () => null],
  ])("%s", (_, alive, look) => expect(ownerAlive(lock, look)).toBe(alive));

  // v3.17.3 起标记里还记着看板自己是什么时候启动的
  const own = { ...lock, startedAt: at - 3_000 };
  it.each<[string, boolean, () => LockOwner | null]>([
    ["同一个程序", true, is("node", at - 3_200)],
    ["电脑很忙，系统记的启动时间比它自己记的早不少", true, is("node", at - 40_000)],
    ["写标记以后才启动的 node，是后来拿到编号的", false, is("node", at + 5_000)],
    ["不是 node 的，不是它", false, is("conhost", at - 3_200)],
    ["查不到什么时候启动的，当它还在", true, is("node", NaN)],
    ["什么都查不出来，当它还在", true, () => null],
  ])("记着启动时间的标记：%s", (_, alive, look) => expect(ownerAlive(own, look)).toBe(alive));

  it("启动以后、写标记以前电脑往回对过时：看板开着，不能当它不在", () => {
    expect(ownerAlive({ ...lock, startedAt: at + 3_600_000 }, is("node", at + 3_599_800))).toBe(true);
  });

  it("才写了几秒的也要查：Windows 上编号三秒就会给别的程序", () => {
    const recent = Date.now() - 5_000;
    const fresh = { pid: process.ppid, acquiredAt: new Date(recent).toISOString(), startedAt: recent - 800 };
    expect(ownerAlive(fresh, is("cmd", recent + 3_000))).toBe(false);
    expect(ownerAlive(fresh, is("node", recent + 3_000))).toBe(false);
    expect(ownerAlive(fresh, is("node", recent - 900))).toBe(true);
    // 上一版写的标记没记启动时间：只认得出不是 node 的
    expect(ownerAlive({ pid: process.ppid, acquiredAt: fresh.acquiredAt }, is("cmd", recent + 3_000))).toBe(false);
    expect(ownerAlive({ pid: process.ppid, acquiredAt: fresh.acquiredAt }, is("node", recent + 3_000))).toBe(true);
  });

  it("编号不在了就不是它；刚写的锁不用查", () => {
    const never = () => {
      throw new Error("不该查");
    };
    expect(ownerAlive({ ...lock, pid: 2 ** 30 }, never)).toBe(false);
    expect(ownerAlive(null, never)).toBe(false);
    expect(ownerAlive({ ...lock, acquiredAt: new Date().toISOString() }, never)).toBe(true);
  });

  it.each([["server/db/dataDirLock.ts", server], ["scripts/lib/dataDirLock.mjs", script]])("%s：旧标记的编号正好是自己现在的：重写成自己的，别人才认得出看板开着", (_, lib) => {
    const base = mkdtempSync(join(tmpdir(), "pglite-same-"));
    const dir = join(base, "db");
    try {
      writeFileSync(`${dir}.lock.json`, lockOf(process.pid, 480));
      const before = Date.now();
      expect(lib.acquireDataDirLock(dir, { mode: "runtime", owner: "api" }).pid).toBe(process.pid);
      const now = lib.readDataDirLock(dir)!;
      expect(Date.parse(now.acquiredAt)).toBeGreaterThanOrEqual(before);
      expect(now.startedAt).toBeGreaterThan(before - 24 * 3_600_000);
      // 自己的再拿一次还是它，不重写
      expect(lib.acquireDataDirLock(dir, { mode: "runtime", owner: "api" }).acquiredAt).toBe(now.acquiredAt);
      expect(() => lib.acquireDataDirLock(dir, { mode: "maintenance", owner: "backup" })).toThrow(/占用/);
      expect(readdirSync(base)).toEqual(["db.lock.json"]);
    } finally {
      removeSync(base);
    }
  });

  it("真的程序：看板刚被强行关掉，编号马上给了别的程序，能打开", () => {
    const base = mkdtempSync(join(tmpdir(), "pglite-soon-"));
    const other = notBoard();
    const node = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    try {
      const wrote = Date.now() - 6_000;
      const open = (name: string, pid: number) => {
        writeFileSync(join(base, `${name}.lock.json`), JSON.stringify({ mode: "runtime", pid, owner: "api", acquiredAt: new Date(wrote).toISOString(), hostname: "", startedAt: wrote - 900 }));
        return acquireDataDirLock(join(base, name), { mode: "runtime", owner: "api" }).pid;
      };
      expect(open("别的程序", other.pid!)).toBe(process.pid);
      // Linux 查不到可靠的启动时间，是 node 就拦住
      if (process.platform === "linux") expect(() => open("node", node.pid!)).toThrow(DataDirLockError);
      else expect(open("后来才开的 node", node.pid!)).toBe(process.pid);
    } finally {
      other.kill();
      node.kill();
      removeSync(base);
    }
  }, 60_000);

  it("真的程序：别的程序拿到了编号，能打开；是个开着的 node，拦住", () => {
    const base = mkdtempSync(join(tmpdir(), "pglite-pid-"));
    const other = notBoard();
    const board = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    try {
      const open = (name: string, text: string) => {
        writeFileSync(join(base, `${name}.lock.json`), text);
        return acquireDataDirLock(join(base, name), { mode: "runtime", owner: "api" }).pid;
      };
      expect(open("别的程序", lockOf(other.pid!, 480))).toBe(process.pid);
      // Linux 的启动时间会跟着对时变，不拿来判断：照样拦住
      if (process.platform === "linux") expect(() => open("node", lockOf(board.pid!, 480))).toThrow(DataDirLockError);
      else expect(open("后来才开的 node", lockOf(board.pid!, 480))).toBe(process.pid);
      expect(() => open("看板", lockOf(board.pid!, 5))).toThrow(DataDirLockError);
      expect(readDataDirLock(join(base, "看板"))?.pid).toBe(board.pid);
    } finally {
      other.kill();
      board.kill();
      removeSync(base);
    }
  }, 60_000);
});

describe("v3.1 几个程序同时启动，只有一个拿得到数据库", () => {
  const PROCS = 6;
  const ROUNDS = 150;
  /** 每个程序跑很多轮，每轮大家在同一毫秒抢同一把锁；抢到的一直占着，等全部跑完才退出。 */
  const code = (module: string, base: string, rounds: number) => `
    const { acquireDataDirLock } = await import(${JSON.stringify(pathToFileURL(resolve(module)).href)});
    console.log("ready");
    process.stdin.once("data", (b) => {
      const start = Number(b), got = [], other = [];
      for (let r = 0; r < ${rounds}; r++) {
        while (Date.now() < start + r * 10);
        try { acquireDataDirLock(${JSON.stringify(base)} + "/" + r, { mode: "runtime", owner: "api" }); got.push(r); }
        catch (e) { if (e.code !== "data_dir_busy") other.push(String(e)); }
      }
      console.log(JSON.stringify({ got, other }));
    });`;
  async function race(module: string, base: string, rounds = ROUNDS): Promise<{ got: number[]; other: string[] }[]> {
    const kids = Array.from({ length: PROCS }, () => spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", code(module, base, rounds)], { stdio: ["pipe", "pipe", "inherit"] }));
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

  it.each(["server/db/dataDirLock.ts", "scripts/lib/dataDirLock.mjs"])("%s：旧锁的编号给了别的程序，几个窗口一起打开也只有一个进得去", async (module) => {
    // 文件夹名用中文：Node 在 Windows 上会悄悄删不掉里面的临时文件（见 scripts/lib/files.mjs）
    const base = mkdtempSync(join(tmpdir(), "占用标记-"));
    const other = notBoard();
    // Windows 上看一眼要起一次 PowerShell，少跑几轮
    const rounds = process.platform === "win32" ? 2 : 20;
    try {
      for (let r = 0; r < rounds; r++) writeFileSync(join(base, `${r}.lock.json`), lockOf(other.pid!, 60 + r));
      const out = await race(module, base, rounds);
      expect(out.flatMap((x) => x.other)).toEqual([]);
      expect(Array.from({ length: rounds }, (_, r) => out.filter((x) => x.got.includes(r)).length)).toEqual(Array(rounds).fill(1));
      expect(readdirSync(base).filter((n) => !/^\d+\.lock\.json$/.test(n))).toEqual([]);
    } finally {
      other.kill();
      removeSync(base);
    }
  }, 60_000);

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
