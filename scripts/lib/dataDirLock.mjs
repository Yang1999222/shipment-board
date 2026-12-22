/**
 * Plain JS twin of server/db/dataDirLock.ts for Node CLI scripts (no tsx).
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

export function lockPathForDataDir(dataDir) {
  return `${dataDir.replace(/[\\/]+$/, "")}.lock.json`;
}

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readDataDirLock(dataDir) {
  const path = lockPathForDataDir(dataDir);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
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

function writeLockAtomic(path, info) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

export function acquireDataDirLock(dataDir, input) {
  const path = lockPathForDataDir(dataDir);
  const current = readDataDirLock(dataDir);

  if (current && pidAlive(current.pid)) {
    const sameHolder =
      current.pid === process.pid && current.mode === input.mode;
    if (sameHolder) return current;
    if (!input.force) {
      const err = new Error(
        `PGlite 数据目录正被占用（${current.mode} · pid ${current.pid} · ${current.owner}）。` +
          (input.mode === "maintenance"
            ? "请先停止 API（npm run server / npm run dev），再执行离线维护。"
            : current.mode === "runtime"
              ? "看板已经在另一个窗口里运行：直接用那个，或先关掉它再打开。"
              : "请等待离线维护结束，或清除过期锁后重启。"),
      );
      err.code = "data_dir_busy";
      err.current = current;
      throw err;
    }
  }

  const info = {
    mode: input.mode,
    pid: process.pid,
    owner: input.owner,
    acquiredAt: new Date().toISOString(),
    hostname: hostname(),
  };
  writeLockAtomic(path, info);
  return info;
}

export function releaseDataDirLock(dataDir, opts = {}) {
  const path = lockPathForDataDir(dataDir);
  const current = readDataDirLock(dataDir);
  if (!current) return false;
  if (!opts.force && current.pid !== process.pid && pidAlive(current.pid)) {
    const err = new Error(
      `无法释放锁：由其他进程持有（pid ${current.pid} · ${current.owner}）`,
    );
    err.code = "data_dir_busy";
    err.current = current;
    throw err;
  }
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
