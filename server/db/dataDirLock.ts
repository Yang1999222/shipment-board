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
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

export type DataDirLockMode = "runtime" | "maintenance";

export type DataDirLockInfo = {
  mode: DataDirLockMode;
  pid: number;
  owner: string;
  acquiredAt: string;
  hostname: string;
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

function pidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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
 * Acquire exclusive access to a PGlite data directory.
 * Stale locks (dead pid) are stolen. Pass force=true only for emergency CLI.
 */
export function acquireDataDirLock(
  dataDir: string,
  input: { mode: DataDirLockMode; owner: string; force?: boolean },
): DataDirLockInfo {
  const path = lockPathForDataDir(dataDir);
  const current = readDataDirLock(dataDir);

  if (current && pidAlive(current.pid)) {
    const sameHolder =
      current.pid === process.pid && current.mode === input.mode;
    if (sameHolder) return current;

    if (!input.force) {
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
  }

  const info: DataDirLockInfo = {
    mode: input.mode,
    pid: process.pid,
    owner: input.owner,
    acquiredAt: new Date().toISOString(),
    hostname: hostname(),
  };
  writeLockAtomic(path, info);
  return info;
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
    pidAlive(current.pid)
  ) {
    throw new DataDirLockError(
      `无法释放锁：由其他进程持有（pid ${current.pid} · ${current.owner}）`,
      current,
    );
  }
  if (
    !opts?.force &&
    opts?.owner &&
    current.owner !== opts.owner &&
    current.pid === process.pid
  ) {
    // Same process, different owner label — still allow release by pid.
  }
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
