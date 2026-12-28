/**
 * 备份与恢复: every snapshot the board can go back to, and a restore chosen on
 * the page.
 *
 * Snapshots (all `pglite-….tar.gz`, the format the automatic backup writes;
 * `….tar.gz.enc` when a backup password is set, scripts/lib/backupCrypto.mjs):
 *   - <备份文件夹>/                 每日自动备份 (BACKUP_KEEP)
 *   - <备份文件夹>/safety/          升级前 / 恢复前 / 回退前 safety copies (SAFETY_KEEP)
 *
 * A restore cannot replace the database while it is open, so choosing one
 * writes `<数据文件夹>/restore-pending.json`; the next start unpacks it before
 * the database opens (scripts/lib/restoreSnapshot.mjs: staged, verified, old
 * folder kept as `pglite.before-restore`). Before that, the live data is
 * snapshotted into safety/, so a restore can itself be undone from the page.
 *
 * An encrypted snapshot is checked with the password when it is chosen (the
 * saved one, or one typed on the page for a backup made under an older
 * password; that one is kept in restore-pending.json, mode 0600, until the
 * next start removes the file).
 */
import type { PGlite } from "@electric-sql/pglite";
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { getDataDir } from "../db/client.ts";
import { restoreSnapshotInto } from "../../scripts/lib/restoreSnapshot.mjs";
import { BackupPasswordError, readBackupFile } from "../../scripts/lib/backupCrypto.mjs";
import { mailKeyPath } from "./appSettings.ts";
import { backupDir, backupPassword, listBackups, runBackup, type BackupFile } from "./autoBackup.ts";
import { openField, seal } from "./secretBox.ts";
import { removeSync } from "../../scripts/lib/files.mjs";

export const SAFETY_KEEP = 10;

export type SnapshotKind = "auto" | "upgrade" | "before-restore" | "before-rollback" | "other";

export type Snapshot = {
  /** `auto/<name>` or `safety/<name>`: what the page sends back. */
  id: string;
  kind: SnapshotKind;
  name: string;
  bytes: number;
  at: string;
  /** Made with a backup password (`.tar.gz.enc`). */
  encrypted: boolean;
  /** Versions for an upgrade snapshot (from may be "unknown"). */
  from?: string;
  to?: string;
};

export type RestoreRecord = {
  id: string;
  at: string;
  ok: boolean;
  orders?: number;
  message: string;
};

export type PendingRestore = {
  id: string;
  file: string;
  requestedAt: string;
  /** Safety snapshot of the data as it was when the restore was chosen. */
  safety: string | null;
  /** Typed on the page for an encrypted backup when it is not the saved password. */
  password?: string;
};

export function safetyDir(): string {
  return join(backupDir(), "safety");
}

function dataHome(): string {
  return dirname(resolve(getDataDir()));
}

export function pendingPath(): string {
  return join(dataHome(), "restore-pending.json");
}

function lastPath(): string {
  return join(dataHome(), "restore-last.json");
}

// 版本号里可以有横杠（3.0.0-alpha.2）
const UPGRADE = /^pglite-upgrade-([0-9A-Za-z.-]+?)-to-([0-9A-Za-z.-]+?)-\d{4}-\d{2}-\d{2}T/;

function describe(prefix: "auto" | "safety", f: BackupFile): Snapshot {
  const base = { id: `${prefix}/${f.name}`, name: f.name, bytes: f.bytes, at: f.at, encrypted: f.name.endsWith(".enc") };
  if (prefix === "auto") return { ...base, kind: "auto" };
  const up = UPGRADE.exec(f.name);
  if (up) return { ...base, kind: "upgrade", from: up[1], to: up[2] };
  if (f.name.startsWith("pglite-before-restore-")) return { ...base, kind: "before-restore" };
  if (f.name.startsWith("pglite-before-rollback-")) return { ...base, kind: "before-rollback" };
  return { ...base, kind: "other" };
}

/** Newest first, both folders. */
export function listSnapshots(): Snapshot[] {
  return [
    ...listBackups(backupDir()).map((f) => describe("auto", f)),
    ...listBackups(safetyDir()).map((f) => describe("safety", f)),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

const ID = /^(auto|safety)\/(pglite-[0-9A-Za-z._-]+\.tar\.gz(?:\.enc)?)$/;

/** A listed snapshot's file, or null (unknown id, path tricks, symlink, deleted). */
export function snapshotFile(id: unknown): { snapshot: Snapshot; file: string } | null {
  if (typeof id !== "string") return null;
  const m = ID.exec(id);
  if (!m) return null;
  const snapshot = listSnapshots().find((s) => s.id === id);
  if (!snapshot) return null;
  const dir = m[1] === "auto" ? backupDir() : safetyDir();
  const file = join(dir, m[2]!);
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const realDir = realpathSync(dir);
    const realFile = realpathSync(file);
    const rel = relative(realDir, realFile);
    if (!rel || rel === ".." || rel.startsWith("..\\") || rel.startsWith("../") || isAbsolute(rel)) return null;
    return { snapshot, file };
  } catch {
    return null;
  }
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(path: string, value: unknown) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* not supported on some filesystems (e.g. Windows) */
  }
}

export function pendingRestore(): PendingRestore | null {
  const raw = readJson<Record<string, unknown>>(pendingPath());
  if (!raw || typeof raw.file !== "string" || typeof raw.id !== "string") return null;
  const out: PendingRestore = {
    id: raw.id,
    file: raw.file,
    requestedAt: typeof raw.requestedAt === "string" ? raw.requestedAt : "",
    safety: typeof raw.safety === "string" ? raw.safety : null,
  };
  if (raw.password !== undefined) {
    const opened = openField(raw.password, mailKeyPath());
    if (opened.text) out.password = opened.text;
  }
  return out;
}

export function lastRestore(): RestoreRecord | null {
  return readJson<RestoreRecord>(lastPath());
}

export type RequestResult =
  | { ok: true; pending: PendingRestore; snapshot: Snapshot }
  | { ok: false; code: "not_found" | "safety_failed" | "password_needed" | "wrong_password"; message: string };

/**
 * Choose a snapshot to go back to. With the live database (`client`), the
 * current data is snapshotted first; in 恢复模式 (no database) it is not, the
 * broken folder is kept as `pglite.before-restore` instead.
 */
export async function requestRestore(client: PGlite | null, id: unknown, typed?: unknown): Promise<RequestResult> {
  const found = snapshotFile(id);
  if (!found) return { ok: false, code: "not_found", message: "找不到这份备份，刷新页面再试。" };
  const given = typeof typed === "string" && typed.trim() ? typed.trim().slice(0, 256) : null;
  const saved = backupPassword();
  let password: string | undefined;
  if (found.snapshot.encrypted) {
    // Check now, so a wrong password never reaches the restart.
    const pw = given || saved;
    try {
      readBackupFile(found.file, pw);
    } catch (err) {
      if (err instanceof BackupPasswordError) {
        const code = err.code === "wrong_password" && !given ? "password_needed" : err.code;
        const message =
          code === "password_needed"
            ? saved
              ? "这份备份是用另一个备份密码加密的（可能是改密码以前做的），请输入当时的备份密码。"
              : "这份备份加密了，请输入备份密码。"
            : "备份密码不对，打不开这份备份。";
        return { ok: false, code, message };
      }
      throw err;
    }
    if (given && given !== saved) password = given;
  }
  let safety: string | null = null;
  if (client) {
    const r = await runBackup(client, { dir: safetyDir(), keep: SAFETY_KEEP, label: "before-restore" });
    if (!r.ok) {
      return { ok: false, code: "safety_failed", message: `先给当前数据做备份时失败，为了安全没有恢复：${r.message}` };
    }
    safety = r.file.name;
  }
  const shown: PendingRestore = {
    id: found.snapshot.id,
    file: found.file,
    requestedAt: new Date().toISOString(),
    safety,
  };
  const pendingDisk = {
    ...shown,
    ...(password ? { password: seal(password, mailKeyPath()) } : {}),
  };
  writeJson(pendingPath(), pendingDisk);
  // The typed password stays sealed in the file only; never in what goes back to the page.
  return { ok: true, pending: shown, snapshot: found.snapshot };
}

export function restoreStatus(code: string): number {
  if (code === "not_found") return 404;
  if (code === "password_needed" || code === "wrong_password") return 400;
  return 500;
}

export function cancelRestore(): boolean {
  if (!existsSync(pendingPath())) return false;
  removeSync(pendingPath());
  return true;
}

/**
 * At start, before the database opens: do a chosen restore. The request is
 * removed first, so a restore that crashes the process is not retried forever.
 */
export async function applyPendingRestore(): Promise<RestoreRecord | null> {
  const pending = pendingRestore();
  if (!pending) return null;
  removeSync(pendingPath());
  const at = new Date().toISOString();
  let record: RestoreRecord;
  try {
    const r = await restoreSnapshotInto(resolve(getDataDir()), pending.file, {
      password: pending.password || backupPassword(),
    });
    record = r.ok
      ? {
          id: pending.id,
          at,
          ok: true,
          orders: r.orders,
          message: `已恢复到备份 ${pending.id.split("/")[1]}（订单 ${r.orders} 条）。` +
            (pending.safety ? `恢复前的数据也备份了一份（${pending.safety}），可以随时换回来。` : ""),
        }
      : { id: pending.id, at, ok: false, message: r.message };
  } catch (err) {
    record = { id: pending.id, at, ok: false, message: `恢复失败，当前数据没动：${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    writeJson(lastPath(), record);
  } catch {
    /* shown in the log either way */
  }
  return record;
}
