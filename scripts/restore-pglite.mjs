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
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { boardBackupPassword, boardPgliteDir } from "./lib/storageHome.mjs";
import { restoreFolderInto, restoreSnapshotInto } from "./lib/restoreSnapshot.mjs";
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
  console.error("用法：node scripts/restore-pglite.mjs --from <backups/auto/pglite-….tar.gz 或 db:backup 的文件夹>");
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
  // 两种都先在旁边解开、打开看过，才换；原来的留在 <pglite>.before-restore
  const packed = /\.(tar\.gz|tgz|tar\.gz\.enc)$/.test(src);
  const r = packed ? await restoreSnapshotInto(dest, src, { password: boardBackupPassword(root) }) : await restoreFolderInto(dest, src);
  if (r.ok) {
    console.log(`备份已打开，订单 ${r.orders} 条${r.previous ? `；原来的数据保留在 ${r.previous}` : ""}`);
    console.log(`已从 ${src} 恢复到 ${dest}`);
    console.log("请重新启动 API（npm run server / npm run dev）并抽查订单与时间线。");
  } else {
    console.error(r.message);
    if (r.code) console.error("用别的密码打开：在 .env 里临时写 BACKUP_PASSWORD=<那时的备份密码>，再运行一次。");
    process.exitCode = 1;
  }
} finally {
  try {
    releaseDataDirLock(dest, { force: true });
  } catch {
    // ignore
  }
}
