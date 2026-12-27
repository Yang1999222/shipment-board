/**
 * Restore a database snapshot (`pglite-….tar.gz`, or `.tar.gz.enc` when a
 * backup password is set: scripts/lib/backupCrypto.mjs; from the automatic backup
 * or a safety backup) into a PGlite folder, and take one offline.
 *
 * Shared by the server (a restore chosen on the page runs at the next start,
 * before the database opens), `npm run db:restore` and `npm run rollback`.
 *
 * Never leaves a half-restored database in use:
 *   1. unpack into `<pglite>.restoring` and open it (orders must be readable)
 *   2. move the current folder aside to `<pglite>.before-restore`
 *   3. rename the new one into place
 * Any failure before step 3 leaves the current database untouched.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BackupPasswordError, ENC_SUFFIX, encryptBackup, readBackupFile } from "./backupCrypto.mjs";

/**
 * renameSync, retried for a few seconds on Windows: antivirus and the search
 * indexer briefly hold files that were just written (EPERM / EBUSY / EACCES).
 */
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const busy = ["EPERM", "EBUSY", "EACCES"].includes(err?.code);
      if (!busy || i >= 20) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };

/** Pid holding the folder's lock, if it is alive and not us. */
export function lockHolder(pgliteDir) {
  try {
    const lock = JSON.parse(readFileSync(`${pgliteDir.replace(/[\\/]+$/, "")}.lock.json`, "utf8"));
    const pid = Number(lock.pid);
    if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

async function openAndCount(dir, loadDataDir) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(dir, loadDataDir ? { loadDataDir } : undefined);
  try {
    await pg.waitReady;
    const { rows } = await pg.query("select count(*)::int as n from orders");
    return Number(rows[0]?.n ?? 0);
  } finally {
    await pg.close().catch(() => {});
  }
}

/** `<pglite>.restoring` 已经打开看过没问题：换上去，原来的留在 `<pglite>.before-restore`。 */
function swapIn(dir, orders) {
  const staging = `${dir}.restoring`;
  const previous = `${dir}.before-restore`;
  let kept = null;
  if (existsSync(dir)) {
    rmSync(previous, RM);
    renameRetry(dir, previous);
    kept = previous;
  }
  try {
    renameRetry(staging, dir);
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* Windows */
    }
  } catch (err) {
    // Put the old one back: the board must keep a database.
    if (kept) renameRetry(previous, dir);
    rmSync(staging, RM);
    return { ok: false, message: `替换数据库失败，已恢复原样：${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true, orders, previous: kept };
}

/**
 * 从文件夹恢复（`npm run db:backup` 拷出来的那种）。先拷一份、打开数得出订单，才动现在的数据库：
 * 以前不看是什么就换，拿台账 JSON 来「恢复」，数据库就没了。
 * @param {string} pgliteDir
 * @param {string} from
 * @returns {Promise<{ ok: true, orders: number, previous: string | null } | { ok: false, message: string }>}
 */
export async function restoreFolderInto(pgliteDir, from) {
  const dir = pgliteDir.replace(/[\\/]+$/, "");
  if (!statSync(from, { throwIfNoEntry: false })?.isDirectory() || !existsSync(join(from, "PG_VERSION")))
    return { ok: false, message: `这不是数据库备份，没有恢复（当前数据没动）：${from}\n能恢复的有两种：backups/auto 里的 pglite-….tar.gz（或 .tar.gz.enc），和 npm run db:backup 拷出来的文件夹。台账 JSON 只用来查账对数，不能恢复。` };
  const holder = lockHolder(dir);
  if (holder) return { ok: false, message: `数据库正被另一个看板使用（进程 ${holder}），先关掉它再恢复。` };
  const staging = `${dir}.restoring`;
  rmSync(staging, RM);
  let orders;
  try {
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    cpSync(from, staging, { recursive: true });
    orders = await openAndCount(staging);
  } catch (err) {
    rmSync(staging, RM);
    return { ok: false, message: `备份打不开，没有恢复（当前数据没动）：${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` };
  }
  return swapIn(dir, orders);
}

/**
 * @param {string} pgliteDir  the board's database folder
 * @param {string} file       a .tar.gz snapshot (or .tar.gz.enc)
 * @param {{ password?: string | null }} [opts]  needed for an encrypted one
 * @returns {Promise<{ ok: true, orders: number, previous: string | null } | { ok: false, message: string, code?: "password_needed" | "wrong_password" }>}
 */
export async function restoreSnapshotInto(pgliteDir, file, opts = {}) {
  const dir = pgliteDir.replace(/[\\/]+$/, "");
  if (!existsSync(file)) return { ok: false, message: `找不到备份文件：${file}` };
  const holder = lockHolder(dir);
  if (holder) return { ok: false, message: `数据库正被另一个看板使用（进程 ${holder}），先关掉它再恢复。` };
  let data;
  try {
    data = readBackupFile(file, opts.password);
  } catch (err) {
    if (err instanceof BackupPasswordError) return { ok: false, code: err.code, message: `${err.message}没有恢复，当前数据没动。` };
    throw err;
  }
  const staging = `${dir}.restoring`;
  rmSync(staging, RM);
  let orders;
  try {
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    orders = await openAndCount(staging, new Blob([data]));
  } catch (err) {
    rmSync(staging, RM);
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `备份文件打不开，没有恢复（当前数据没动）：${msg.slice(0, 200)}` };
  }
  return swapIn(dir, orders);
}

/**
 * Snapshot a database that is not running (the API is stopped), the same
 * format the automatic backup writes (encrypted with `opts.password`).
 * Returns the file path.
 */
export async function snapshotOffline(pgliteDir, outDir, label, opts = {}) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(pgliteDir);
  try {
    await pg.waitReady;
    const dump = await pg.dumpDataDir("gzip");
    const plain = Buffer.from(await dump.arrayBuffer());
    const data = opts.password ? encryptBackup(plain, opts.password) : plain;
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const name = `pglite-${label}-${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz${opts.password ? ENC_SUFFIX : ""}`;
    const tmp = join(outDir, `.${name}.tmp`);
    const finalPath = join(outDir, name);
    writeFileSync(tmp, data, { mode: 0o600 });
    renameRetry(tmp, finalPath);
    try {
      chmodSync(finalPath, 0o600);
    } catch {
      /* Windows */
    }
    return finalPath;
  } finally {
    await pg.close().catch(() => {});
  }
}
