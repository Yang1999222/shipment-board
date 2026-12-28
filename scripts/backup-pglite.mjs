#!/usr/bin/env node
/**
 * Stop-write friendly PGlite directory backup (file copy).
 * Acquires a maintenance lock; refuses if the API holds the runtime lock.
 *
 * Usage:
 *   node scripts/backup-pglite.mjs
 *   node scripts/backup-pglite.mjs --out backups/pglite-manual
 *   node scripts/backup-pglite.mjs --force
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { boardBackupPassword, boardPgliteDir } from "./lib/storageHome.mjs";
import {
  acquireDataDirLock,
  releaseDataDirLock,
} from "./lib/dataDirLock.mjs";
import { copySync } from "./lib/files.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = boardPgliteDir(root);
const force = process.argv.includes("--force");

const outFlag = process.argv.indexOf("--out");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const dest =
  outFlag >= 0 && process.argv[outFlag + 1]
    ? resolve(process.argv[outFlag + 1])
    : join(root, "backups", `pglite-${stamp}`);

if (!existsSync(src)) {
  console.error(`源目录不存在：${src}`);
  process.exit(1);
}

try {
  acquireDataDirLock(src, {
    mode: "maintenance",
    owner: "db:backup",
    force,
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

try {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  copySync(src, dest);
  try {
    chmodSync(dest, 0o700);
  } catch {
    /* Windows */
  }
  writeFileSync(
    join(dest, "BACKUP_META.json"),
    JSON.stringify(
      {
        kind: "pglite-dir-copy",
        source: src,
        exportedAt: new Date().toISOString(),
        note: "Restore with: node scripts/restore-pglite.mjs --from <this-dir>",
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(`PGlite 已备份到 ${dest}`);
  if (boardBackupPassword(root)) {
    console.warn("注意：这是不加密的文件夹副本（备份密码只对自动备份 / 「立即备份」生效），别放到网盘上。");
  }
} finally {
  try {
    releaseDataDirLock(src, { force: true });
  } catch {
    // ignore
  }
}
