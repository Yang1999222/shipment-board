#!/usr/bin/env node
/**
 * Restore a PGlite directory backup into PGLITE_DATA_DIR (default data/pglite).
 * Acquires maintenance lock; refuses if API holds runtime lock.
 *
 * --from takes a directory copy (npm run db:backup) or a .tar.gz snapshot
 * written by the API's automatic backup (backups/auto/pglite-….tar.gz).
 *
 * Usage:
 *   node scripts/restore-pglite.mjs --from backups/auto/pglite-....tar.gz
 *   node scripts/restore-pglite.mjs --from backups/pglite-...
 *   node scripts/restore-pglite.mjs --from backups/pglite-... --force
 *
 * An encrypted snapshot (.tar.gz.enc) is opened with BACKUP_PASSWORD or the
 * password saved on the settings page; for another (older) password set
 * BACKUP_PASSWORD for this one run.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { boardBackupPassword, boardPgliteDir } from "./lib/storageHome.mjs";
import { restoreSnapshotInto } from "./lib/restoreSnapshot.mjs";
import {
  acquireDataDirLock,
  releaseDataDirLock,
} from "./lib/dataDirLock.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dest = boardPgliteDir(root);
const force = process.argv.includes("--force");

const fromFlag = process.argv.indexOf("--from");
const src =
  fromFlag >= 0 && process.argv[fromFlag + 1]
    ? resolve(process.argv[fromFlag + 1])
    : "";

if (!src) {
  console.error("用法：node scripts/restore-pglite.mjs --from <backup-dir>");
  process.exit(1);
}
if (!existsSync(src)) {
  console.error(`备份不存在：${src}`);
  process.exit(1);
}

try {
  acquireDataDirLock(dest, {
    mode: "maintenance",
    owner: "db:restore",
    force,
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

try {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  if (src.endsWith(".tar.gz") || src.endsWith(".tgz") || src.endsWith(".tar.gz.enc")) {
    // Unpacked and opened beside the current one first; the old folder is
    // kept as <pglite>.before-restore.
    const r = await restoreSnapshotInto(dest, src, { password: boardBackupPassword(root) });
    if (!r.ok) {
      console.error(r.message);
      if (r.code) console.error("用别的密码打开：在 .env 里临时写 BACKUP_PASSWORD=<那时的备份密码>，再运行一次。");
      process.exitCode = 1;
    } else {
      console.log(`快照已解开，订单 ${r.orders} 条${r.previous ? `；原来的数据保留在 ${r.previous}` : ""}`);
    }
  } else {
    const cleanDest = dest.replace(/[\\/]+$/, "");
    const staging = `${cleanDest}.restoring`;
    const previous = `${cleanDest}.before-restore`;
    const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
    rmSync(staging, RM);
    try {
      cpSync(src, staging, { recursive: true });
      try {
        chmodSync(staging, 0o700);
      } catch {
        /* Windows */
      }
    } catch (err) {
      rmSync(staging, RM);
      throw err;
    }
    let kept = false;
    if (existsSync(cleanDest)) {
      rmSync(previous, RM);
      renameSync(cleanDest, previous);
      kept = true;
    }
    try {
      renameSync(staging, cleanDest);
    } catch (err) {
      if (kept) renameSync(previous, cleanDest);
      rmSync(staging, RM);
      throw err;
    }
  }
  if (!process.exitCode) console.log(`已从 ${src} 恢复到 ${dest}`);
  console.log(
    "请重新启动 API（npm run server / npm run dev）并抽查订单与时间线。",
  );
} finally {
  try {
    releaseDataDirLock(dest, { force: true });
  } catch {
    // ignore
  }
}
