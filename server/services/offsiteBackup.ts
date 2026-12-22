/**
 * v3 异地备份（需求 R1.7）：每次备份后，把加密的备份文件再复制到最多两个别的位置
 * （网盘同步文件夹、NAS / 另一台电脑的共享文件夹），电脑坏了、丢了也找得回数据。
 *
 * - 必须设了备份密码：放出去的文件里是全部订单和邮件，只复制 `.tar.gz.enc`。
 * - 开启时用用户当场输入的密码，把异地那份读回来、解密、真的打开一次，数得出订单才算开启。
 * - 每次复制后读回来核对；NAS 没开、网盘没装好就记下原因，隔一会儿再补，不影响本机备份。
 * - 只管自己建的子文件夹 `shipment-board-backup`，里面也只删自己命名的旧备份。
 * - 停用只是不再复制，已经放出去的文件不删。
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { BackupPasswordError, decryptBackup } from "../../scripts/lib/backupCrypto.mjs";
import { getDataDir } from "../db/client.ts";
import { checkFolder } from "../storageLocation.ts";
import { readAppSettings, saveOffsiteTargets, type OffsiteTarget } from "./appSettings.ts";
import { backupDir, backupKeep, backupPassword, listBackups, runBackup, setAfterBackup } from "./autoBackup.ts";

export const OFFSITE_MAX = 2;
/** 用户选的文件夹里，只用这一个子文件夹。 */
export const OFFSITE_SUBDIR = "shipment-board-backup";
/** 没复制成的隔多久再补一次。 */
export const OFFSITE_RETRY_MS = 30 * 60_000;
const OURS = /^pglite-\d{4}-\d{2}-\d{2}T[\dZ-]+\.tar\.gz\.enc$/;

export type OffsiteView = {
  dir: string;
  verifiedAt: string;
  files: number;
  newestAt: string | null;
  /** 本机最新那份加密备份已经在这里了 */
  upToDate: boolean;
  lastError: string | null;
};

const lastErrors = new Map<string, string>();

export function offsiteTargets(): OffsiteTarget[] {
  return readAppSettings().backup.offsite ?? [];
}

const folderOf = (dir: string) => join(dir, OFFSITE_SUBDIR);

function filesIn(dir: string): { name: string; at: string }[] {
  try {
    return readdirSync(folderOf(dir))
      .filter((n) => OURS.test(n))
      .sort()
      .reverse()
      .map((name) => ({ name, at: statSync(join(folderOf(dir), name)).mtime.toISOString() }));
  } catch {
    return [];
  }
}

/** 本机最新一份每日备份，加密的才算。 */
function newestEncrypted(): string | null {
  return listBackups().find((f) => OURS.test(f.name))?.name ?? null;
}

export function offsiteView(): OffsiteView[] {
  const newest = newestEncrypted();
  return offsiteTargets().map((t) => {
    const files = filesIn(t.dir);
    return {
      dir: t.dir,
      verifiedAt: t.verifiedAt,
      files: files.length,
      newestAt: files[0]?.at ?? null,
      upToDate: Boolean(newest && files.some((f) => f.name === newest)),
      lastError: lastErrors.get(t.dir) ?? null,
    };
  });
}

/** 常见网盘的同步文件夹，在这台电脑上找得到的。 */
export function offsiteSuggestions(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const found = [
    env.OneDrive,
    env.OneDriveConsumer,
    env.OneDriveCommercial,
    ...["OneDrive", "Google Drive", "Dropbox", "iCloudDrive", "Nutstore Files", "坚果云"].map((n) => join(home, n)),
    ...(process.platform === "win32" ? ["G:\\My Drive", "G:\\我的云端硬盘"] : []),
  ].filter((p): p is string => Boolean(p && existsSync(p)));
  return [...new Set(found.map((p) => resolve(p)))].filter((p) => !offsiteTargets().some((t) => same(t.dir, p)));
}

function real(p: string): string {
  let r = resolve(p);
  try {
    r = realpathSync.native(r);
  } catch {
    /* 还没建 */
  }
  return process.platform === "win32" ? r.toLowerCase() : r;
}
const same = (a: string, b: string) => real(a) === real(b);
function inside(child: string, parent: string): boolean {
  const rel = relative(real(parent), real(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** 和本机备份在同一块硬盘上（看不出来就当不是）。 */
function onSameDisk(dir: string): boolean {
  try {
    if (process.platform === "win32") return parse(real(dir)).root === parse(real(backupDir())).root;
    return statSync(dir).dev === statSync(backupDir()).dev;
  } catch {
    return false;
  }
}

/** 复制一份，读回来逐字节核对。文件夹不在（NAS 没开、U 盘没插）不新建，免得写进本机的空目录。 */
async function copyTo(dir: string, name: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const folder = folderOf(dir);
  try {
    if (!existsSync(folder)) return { ok: false, message: "找不到备份文件夹：网盘没启动，或者 NAS / 共享没连上（如果是文件夹被删了，停用后重新开启）" };
    const data = await readFile(join(backupDir(), name));
    const tmp = join(folder, `.${name}.tmp`);
    await writeFile(tmp, data);
    const back = await readFile(tmp);
    if (!back.equals(data)) {
      rmSync(tmp, { force: true });
      return { ok: false, message: "复制过去的文件和原来的不一样，已删掉，稍后再试" };
    }
    renameSync(tmp, join(folder, name));
    for (const old of filesIn(dir).slice(backupKeep())) rmSync(join(folder, old.name), { force: true });
    return { ok: true };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return {
      ok: false,
      message:
        code === "ENOSPC"
          ? "那边的空间满了"
          : code === "EACCES" || code === "EPERM" || code === "EROFS"
            ? "没有写入权限"
            : `写不进去：${code || (err instanceof Error ? err.message : String(err))}`,
    };
  }
}

let syncing: Promise<void> | null = null;

/** 把最新一份补到还没有它的位置。备份完立刻跑一次，之后定时补。 */
export function syncOffsite(): Promise<void> {
  syncing ??= (async () => {
    const newest = newestEncrypted();
    if (!newest || !backupPassword()) return;
    await Promise.all(
      offsiteTargets().map(async (t) => {
        if (filesIn(t.dir).some((f) => f.name === newest)) {
          lastErrors.delete(t.dir);
          return;
        }
        const r = await copyTo(t.dir, newest);
        if (r.ok) lastErrors.delete(t.dir);
        else {
          if (lastErrors.get(t.dir) !== r.message) console.error(`[backup] 异地备份没成功（第 ${offsiteTargets().indexOf(t) + 1} 处）：${r.message}`);
          lastErrors.set(t.dir, r.message);
        }
      }),
    );
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

export type AddOffsiteResult =
  | { ok: true; dir: string; orders: number; sameDisk: boolean }
  | { ok: false; status: number; code: string; message: string };

const fail = (status: number, code: string, message: string): AddOffsiteResult => ({ ok: false, status, code, message });

/** 选好文件夹、输一遍密码：备份 → 复制 → 用这个密码试恢复 → 通过才存下来。 */
export async function addOffsite(client: PGlite, rawDir: unknown, typedPassword: unknown): Promise<AddOffsiteResult> {
  const targets = offsiteTargets();
  if (targets.length >= OFFSITE_MAX) return fail(409, "too_many", `最多设 ${OFFSITE_MAX} 处，先停用一处。`);
  const password = backupPassword();
  if (!password) return fail(409, "no_password", "先设置备份密码：放到网盘和 NAS 的备份必须加密。");
  if (typeof typedPassword !== "string" || typedPassword.trim() !== password)
    return fail(400, "wrong_password", "备份密码不对。用你记下来的那个密码再输一遍。");
  // 不替他新建：路径打错时会在本机多出一个空文件夹，看着像开好了
  const typed = typeof rawDir === "string" ? rawDir.trim().replace(/^"(.*)"$/, "$1") : "";
  if (isAbsolute(typed) && !existsSync(typed)) return fail(400, "bad_folder", "找不到这个文件夹。检查有没有写错，或者先在网盘、NAS 上建好。");
  const check = checkFolder(rawDir, "文件夹");
  if (!check.ok) return fail(400, "bad_folder", check.message);
  const dir = basename(check.path) === OFFSITE_SUBDIR ? resolve(check.path, "..") : check.path;
  if (inside(dir, backupDir()) || same(folderOf(dir), backupDir())) return fail(400, "same_place", "这里就是本机备份的位置，换一个别的地方。");
  if (inside(dir, getDataDir())) return fail(400, "same_place", "这里是正在用的数据库，换一个别的地方。");
  if (targets.some((t) => same(t.dir, dir))) return fail(409, "duplicate", "这个文件夹已经在用了。");

  const made = await runBackup(client);
  if (!made.ok) return fail(500, "backup_failed", `备份失败，没有开启：${made.message}`);
  try {
    mkdirSync(folderOf(dir), { recursive: true });
  } catch (err) {
    return fail(400, "bad_folder", `文件夹里建不了子文件夹：${(err as NodeJS.ErrnoException).code || String(err)}`);
  }
  const copied = await copyTo(dir, made.file.name);
  if (!copied.ok) return fail(400, "copy_failed", `没有开启：${copied.message}`);
  const drill = await tryRestore(join(folderOf(dir), made.file.name), typedPassword.trim());
  if (!drill.ok) return fail(500, "drill_failed", `没有开启，试恢复没通过：${drill.message}`);
  saveOffsiteTargets([...offsiteTargets(), { dir, verifiedAt: new Date().toISOString() }]);
  lastErrors.delete(dir);
  return { ok: true, dir, orders: drill.orders, sameDisk: !check.cloud && onSameDisk(dir) };
}

export function removeOffsite(dir: unknown): boolean {
  const targets = offsiteTargets();
  const next = targets.filter((t) => t.dir !== dir);
  if (next.length === targets.length) return false;
  saveOffsiteTargets(next);
  lastErrors.delete(String(dir));
  return true;
}

/** 在内存里把这份备份打开一次，不碰正在用的数据库。 */
async function tryRestore(file: string, password: string): Promise<{ ok: true; orders: number } | { ok: false; message: string }> {
  let pg: PGlite | null = null;
  try {
    const plain = decryptBackup(await readFile(file), password);
    pg = new PGlite({ loadDataDir: new Blob([new Uint8Array(plain)]) });
    await pg.waitReady;
    const { rows } = await pg.query<{ n: number }>("select count(*)::int as n from orders");
    return { ok: true, orders: Number(rows[0]?.n ?? 0) };
  } catch (err) {
    return { ok: false, message: err instanceof BackupPasswordError ? err.message : `备份打不开（${err instanceof Error ? err.message : String(err)}）` };
  } finally {
    await pg?.close().catch(() => {});
  }
}

/** 随看板启动：备份完就复制，没成功的定时补。 */
export function startOffsiteSync() {
  setAfterBackup(() => void syncOffsite());
  const timer = setInterval(() => void syncOffsite(), OFFSITE_RETRY_MS);
  timer.unref?.();
  const first = setTimeout(() => void syncOffsite(), 20_000);
  first.unref?.();
  return {
    stop() {
      setAfterBackup(null);
      clearInterval(timer);
      clearTimeout(first);
    },
  };
}
