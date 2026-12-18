/**
 * Offline scripts (backup / restore): the database folder the board uses.
 * Same order as the server (server/storageLocation.ts): PGLITE_DATA_DIR,
 * then the 设置页「数据存放位置」 pointer, then data/pglite.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { backupPasswordFrom } from "./backupCrypto.mjs";

function readPointer(root) {
  const pointer = resolve(process.env.STORAGE_LOCATION_PATH || join(root, "data", "storage-location.json"));
  if (!existsSync(pointer)) return null;
  try {
    return JSON.parse(readFileSync(pointer, "utf8"));
  } catch {
    return null;
  }
}

/** Where the automatic backups go: BACKUP_DIR, the page's choice, the data folder's backups/, else backups/auto. */
export function boardBackupDir(root) {
  if (process.env.BACKUP_DIR) return resolve(process.env.BACKUP_DIR);
  const loc = readPointer(root);
  if (loc && typeof loc.backupDir === "string" && loc.backupDir.trim()) return loc.backupDir;
  if (loc && !loc.pendingMove && typeof loc.dataDir === "string" && loc.dataDir.trim()) return join(loc.dataDir, "backups");
  return join(root, "backups", "auto");
}

export function boardPgliteDir(root) {
  if (process.env.PGLITE_DATA_DIR) return process.env.PGLITE_DATA_DIR;
  const pointer = resolve(process.env.STORAGE_LOCATION_PATH || join(root, "data", "storage-location.json"));
  if (existsSync(pointer)) {
    try {
      const loc = JSON.parse(readFileSync(pointer, "utf8"));
      // A move not done yet: the data is still in the old place.
      const home = loc.pendingMove?.from || loc.dataDir;
      if (typeof home === "string" && home.trim()) return join(home, "pglite");
    } catch {
      /* damaged pointer: default */
    }
  }
  return join(root, "data", "pglite");
}

/** The settings file the page saves to: APP_SETTINGS_PATH, the data folder's, else data/app-settings.json. */
export function boardAppSettingsPath(root) {
  if (process.env.APP_SETTINGS_PATH) return resolve(process.env.APP_SETTINGS_PATH);
  const loc = readPointer(root);
  const home = loc?.pendingMove?.from || loc?.dataDir;
  if (typeof home === "string" && home.trim()) return join(home, "app-settings.json");
  return join(root, "data", "app-settings.json");
}

/** The backup password the board uses (BACKUP_PASSWORD, else the page's), or null. */
export function boardBackupPassword(root) {
  return backupPasswordFrom(process.env, boardAppSettingsPath(root));
}
