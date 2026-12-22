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
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  const previous = `${dir}.before-restore`;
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

/** 升级之后录的内容按这几张表数；表或列不存在（旧版本、还没上线的功能）就跳过。 */
const ENTERED = [
  ["orders", "订单", "true"],
  ["sales", "卖出", "true"],
  ["cost_entries", "费用", "true"],
  ["consolidations", "合箱", "true"],
  // 系统自动做的（收邮件、查件、同步）不算，只数人在页面上做的
  ["audit_logs", "页面操作", "(actor in ('user', 'admin') or actor like 'member:%')"],
];

/**
 * 看板关着时，数一数 `since` 之后录了多少内容（回退窗口用来建议要不要连数据一起退）。
 * @param {string} pgliteDir
 * @param {Date} since
 * @returns {Promise<{ label: string, count: number }[]>} 只列有的
 */
export async function enteredSince(pgliteDir, since) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(pgliteDir);
  try {
    await pg.waitReady;
    const { rows } = await pg.query(
      "select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'created_at'",
    );
    const have = new Set(rows.map((r) => r.t));
    const out = [];
    for (const [table, label, where] of ENTERED) {
      if (!have.has(table)) continue;
      const r = await pg.query(`select count(*)::int as n from ${table} where created_at > $1 and ${where}`, [since.toISOString()]);
      const count = Number(r.rows[0]?.n ?? 0);
      if (count) out.push({ label, count });
    }
    return out;
  } finally {
    await pg.close().catch(() => {});
  }
}
