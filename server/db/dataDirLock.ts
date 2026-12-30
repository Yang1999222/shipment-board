/**
 * Exclusive lock for a PGlite data directory (plan §4 / G1).
 * Runtime API and offline maintenance (migrate/backup/restore/export) must not
 * open the same dataDir concurrently.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  linkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { ownerAlive, STARTED_AT } from "../../scripts/lib/lockOwner.mjs";
import { removeSync } from "../../scripts/lib/files.mjs";

export type DataDirLockMode = "runtime" | "maintenance";

export type DataDirLockInfo = {
  mode: DataDirLockMode;
  pid: number;
  owner: string;
  acquiredAt: string;
  hostname: string;
  /** 占着它的程序是什么时候启动的（毫秒）；v3.17.2 以前写的没有，是 0 */
  startedAt: number;
};

export class DataDirLockError extends Error {
  code = "data_dir_busy" as const;
  current: DataDirLockInfo | null;
  constructor(message: string, current: DataDirLockInfo | null) {
    super(message);
    this.current = current;
    this.name = "DataDirLockError";
  }
}

export function lockPathForDataDir(dataDir: string): string {
  // Sibling file: data/pglite → data/pglite.lock.json
  return `${dataDir.replace(/[\\/]+$/, "")}.lock.json`;
}

export function readDataDirLock(dataDir: string): DataDirLockInfo | null {
  const path = lockPathForDataDir(dataDir);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as DataDirLockInfo;
    if (!raw || typeof raw !== "object") return null;
    if (raw.mode !== "runtime" && raw.mode !== "maintenance") return null;
    return {
      mode: raw.mode,
      pid: Number(raw.pid) || 0,
      owner: String(raw.owner || ""),
      acquiredAt: String(raw.acquiredAt || ""),
      hostname: String(raw.hostname || ""),
      startedAt: Number(raw.startedAt) || 0,
    };
  } catch {
    return null;
  }
}

function writeLockAtomic(path: string, info: DataDirLockInfo) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * 只在没人占着时建锁文件（O_EXCL，内容一次写好），返回有没有抢到。
 * 以前是「先看有没有锁，再写」，两个看板同时启动会都通过、一起写同一个数据库，把日志写坏。
 */
function createLock(path: string, info: DataDirLockInfo): boolean {
  mkdirSync(dirname(path), { recursive: true });
  const text = JSON.stringify(info, null, 2);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    linkSync(tmp, path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    // 有的盘不支持硬链接（exFAT、部分网络盘）
    try {
      writeFileSync(path, text, { flag: "wx", mode: 0o600 });
      return true;
    } catch (again) {
      if ((again as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw again;
    }
  } finally {
    removeSync(tmp);
  }
}

const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
/** 主人已经不在了；内容读不出来的可能正写到一半，放了一会儿还这样才算坏的。 */
function isStale(path: string, text: string): boolean {
  try {
    return !ownerAlive(JSON.parse(text));
  } catch {
    try {
      return Math.abs(Date.now() - statSync(path).mtimeMs) > 1_000;
    } catch {
      return false;
    }
  }
}

/**
 * 清掉一把过期的锁（内容正好是 text 的那把）。不能看到过期就删：删的那一刻，那里可能已经是别人刚建的新锁。
 * 所以先抢「清这把锁」的资格（名字由旧锁的内容决定，同一把只有一个人抢得到），再核对一遍内容，还是它才删。
 * 旧锁的主人已经不在，别人又没有资格，核对完到删掉之间它不会变。抢到资格的人中途退出了，资格文件也是一把过期的锁，照样清。
 */
function clearStale(path: string, target: string, text: string, info: DataDirLockInfo): void {
  const claim = `${path}.${createHash("sha256").update(text).digest("hex").slice(0, 16)}.claim`;
  if (!createLock(claim, info)) {
    const other = readText(claim);
    if (other !== null && isStale(claim, other)) clearStale(path, claim, other, info);
    return;
  }
  try {
    if (readText(target) === text) unlinkSync(target);
  } catch {
    /* Windows 上别人正读着：下一轮再清 */
  } finally {
    removeSync(claim);
  }
}

/**
 * Acquire exclusive access to a PGlite data directory.
 * Stale locks (dead pid) are stolen. Pass force=true only for emergency CLI.
 */
export function acquireDataDirLock(
  dataDir: string,
  input: { mode: DataDirLockMode; owner: string; force?: boolean },
): DataDirLockInfo {
  const path = lockPathForDataDir(dataDir);
  const info: DataDirLockInfo = {
    mode: input.mode,
    pid: process.pid,
    owner: input.owner,
    acquiredAt: new Date().toISOString(),
    hostname: hostname(),
    startedAt: STARTED_AT,
  };
  for (let tries = 0; ; tries++) {
    if (createLock(path, info)) return info;
    const current = readDataDirLock(dataDir);
    if (current && ownerAlive(current)) {
      if (current.pid === process.pid && current.mode === input.mode) return current;
      if (input.force) {
        writeLockAtomic(path, info);
        return info;
      }
      throw new DataDirLockError(
        `PGlite 数据目录正被占用（${current.mode} · pid ${current.pid} · ${current.owner}）。` +
          (input.mode === "maintenance"
            ? "请先停止 API（npm run server / npm run dev），再执行离线维护。"
            : current.mode === "runtime"
              ? "看板已经在另一个窗口里运行：直接用那个，或先关掉它再打开。"
              : "请等待离线维护结束，或清除过期锁后重启。"),
        current,
      );
    }
    if (tries >= 50) throw new DataDirLockError("数据库的占用标记一直建不好，关掉其他看板窗口后再打开一次。", current);
    const text = readText(path);
    if (text === null) continue; // 刚放掉，再抢一次
    if (isStale(path, text)) clearStale(path, path, text, info);
    pause(tries < 10 ? 5 : 40);
  }
}

export function releaseDataDirLock(
  dataDir: string,
  opts?: { owner?: string; force?: boolean },
): boolean {
  const path = lockPathForDataDir(dataDir);
  const current = readDataDirLock(dataDir);
  if (!current) return false;
  if (
    !opts?.force &&
    current.pid !== process.pid &&
    ownerAlive(current)
  ) {
    throw new DataDirLockError(
      `无法释放锁：由其他进程持有（pid ${current.pid} · ${current.owner}）`,
      current,
    );
  }
  // 主人已经不在的旧锁也不在这里删：下一个来抢的会按规矩清（见 clearStale）
  if (!opts?.force && current.pid !== process.pid) return false;
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
