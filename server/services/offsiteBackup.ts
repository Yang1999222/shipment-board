/**
 * v3 异地备份（需求 R1.7）：每次备份后，把加密的备份文件再复制到最多两个别的位置
 * （网盘同步文件夹、NAS / 另一台电脑的共享文件夹），电脑坏了、丢了也找得回数据。
 *
 * - 必须设了备份密码：放出去的文件里是全部订单和邮件，只复制 `.tar.gz.enc`。
 * - 开启时用用户当场输入的密码，把异地那份读回来、解密、真的打开一次，数得出订单才算开启。
 * - 每次复制后读回来核对；NAS 没开、网盘没装好就记下原因，隔一会儿再补，不影响本机备份。
 * - 异地文件夹一律用异步读写：Windows 上连不上的共享要等约 40 秒才报错，同步读会让整个看板跟着停住。
 *   页面显示的是最近一次看到的情况（seen），打开设置页时最多等 VIEW_WAIT_MS 去刷新。
 * - 读不出备份密码时本机备份不加密、异地也不再复制：页面和主界面都要说出来（offsiteProblem）。
 * - 只管自己建的子文件夹 `shipment-board-backup`，里面也只删自己命名的旧备份。
 * - 停用只是不再复制，已经放出去的文件不删。
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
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
/** 打开设置页时等异地文件夹应答的上限。 */
export const VIEW_WAIT_MS = 2_500;
/** 开启时等文件夹应答的上限。 */
const ADD_WAIT_MS = 15_000;
/** 一直没复制成，过这么久在主界面提醒（NAS 关一两天很平常）。 */
export const OFFSITE_LATE_MS = 3 * 86_400_000;
export const NO_PASSWORD = "读不出备份密码，异地备份已停；现在新做的本机备份也没有加密";
const UNREACHABLE = "找不到备份文件夹：网盘没启动，或者 NAS / 共享没连上（如果是文件夹被删了，停用后重新开启）";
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

type Seen = { files: { name: string; at: string }[]; error: string | null };
/** 每处最近一次看到的情况。 */
const seen = new Map<string, Seen>();
const looking = new Map<string, Promise<void>>();

export function offsiteTargets(): OffsiteTarget[] {
  return readAppSettings().backup.offsite ?? [];
}

const folderOf = (dir: string) => join(dir, OFFSITE_SUBDIR);

/** 去看一眼有哪些备份。同一处同时只看一次，连不上时不会越堆越多。 */
function look(dir: string): Promise<void> {
  let p = looking.get(dir);
  if (!p) {
    p = (async () => {
      try {
        const names = (await readdir(folderOf(dir))).filter((n) => OURS.test(n)).sort().reverse();
        const files = await Promise.all(names.map(async (name) => ({ name, at: (await stat(join(folderOf(dir), name))).mtime.toISOString() })));
        const was = seen.get(dir)?.error ?? null;
        seen.set(dir, { files, error: was === UNREACHABLE ? null : was });
      } catch {
        seen.set(dir, { files: seen.get(dir)?.files ?? [], error: UNREACHABLE });
      }
    })().finally(() => looking.delete(dir));
    looking.set(dir, p);
  }
  return p;
}

/** 等一会儿；到点还没好就不等了。 */
async function within(ms: number, job: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), ms);
  });
  try {
    return await Promise.race([job.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** 设置页用：刷新各处的情况，连不上的不让页面干等。 */
export async function refreshOffsite(ms = VIEW_WAIT_MS): Promise<void> {
  await Promise.all(
    offsiteTargets().map(async (t) => {
      if (!(await within(ms, look(t.dir)))) seen.set(t.dir, { files: seen.get(t.dir)?.files ?? [], error: UNREACHABLE });
    }),
  );
}

/** 本机最新一份每日备份；没加密的不能放出去。 */
function newestLocal(): { name: string; encrypted: boolean } | null {
  const f = listBackups()[0];
  return f ? { name: f.name, encrypted: OURS.test(f.name) } : null;
}

export function offsiteView(): OffsiteView[] {
  const newest = newestLocal();
  const noPassword = !backupPassword();
  return offsiteTargets().map((t) => {
    const s = seen.get(t.dir) ?? { files: [], error: null };
    return {
      dir: t.dir,
      verifiedAt: t.verifiedAt,
      files: s.files.length,
      newestAt: s.files[0]?.at ?? null,
      upToDate: Boolean(!noPassword && !s.error && newest?.encrypted && s.files.some((f) => f.name === newest.name)),
      lastError: noPassword ? NO_PASSWORD : s.error,
    };
  });
}

/** 要在主界面说的事：备份停了，或者有一处好几天没更新。没有就是 null。不碰异地文件夹。 */
export function offsiteProblem(now = Date.now()): string | null {
  const views = offsiteView();
  if (!views.length) return null;
  if (!backupPassword()) return `${NO_PASSWORD}。请重新设置备份密码。`;
  const late = views.filter((v) => !v.upToDate && v.lastError && now - Date.parse(v.newestAt ?? v.verifiedAt) > OFFSITE_LATE_MS);
  if (!late.length) return null;
  const days = Math.floor((now - Math.min(...late.map((v) => Date.parse(v.newestAt ?? v.verifiedAt)))) / 86_400_000);
  return `异地备份已经 ${days} 天没更新：${[...new Set(late.map((v) => v.lastError))].join("；")}。`;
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
  return [...new Set(found.map((p) => resolve(p)))].filter((p) => !offsiteTargets().some((t) => sameText(t.dir, p)));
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
/** 只比文字，不去碰文件夹：已设的位置可能正连不上。 */
const sameText = (a: string, b: string) =>
  process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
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
  const there = await stat(folder).then((st) => st.isDirectory(), () => false);
  if (!there) return { ok: false, message: UNREACHABLE };
  const tmp = join(folder, `.${name}.tmp`);
  try {
    const data = await readFile(join(backupDir(), name));
    await writeFile(tmp, data);
    if (!(await readFile(tmp)).equals(data)) {
      await rm(tmp, { force: true });
      return { ok: false, message: "复制过去的文件和原来的不一样，已删掉，稍后再试" };
    }
    await rename(tmp, join(folder, name));
    const ours = (await readdir(folder)).filter((n) => OURS.test(n)).sort().reverse();
    for (const old of ours.slice(backupKeep())) await rm(join(folder, old), { force: true });
    return { ok: true };
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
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

/** 上次写进日志的原因：同一件事不重复写。 */
let logged = "";
function logOnce(text: string) {
  if (text && text !== logged) console.error(`[backup] ${text}`);
  logged = text;
}

/** 把最新一份补到还没有它的位置。备份完立刻跑一次，之后定时补。 */
export function syncOffsite(): Promise<void> {
  syncing ??= (async () => {
    const targets = offsiteTargets();
    if (!targets.length) return;
    await Promise.all(targets.map((t) => look(t.dir)));
    if (!backupPassword()) {
      logOnce(`${NO_PASSWORD}。请到「设置 → 备份」重新设置备份密码。`);
      return;
    }
    const newest = newestLocal();
    if (!newest?.encrypted) return;
    const failed: string[] = [];
    await Promise.all(
      targets.map(async (t, i) => {
        const now = seen.get(t.dir);
        if (now?.error === UNREACHABLE) {
          failed.push(`第 ${i + 1} 处：${UNREACHABLE}`);
          return;
        }
        if (now?.files.some((f) => f.name === newest.name)) {
          seen.set(t.dir, { files: now.files, error: null });
          return;
        }
        const r = await copyTo(t.dir, newest.name);
        await look(t.dir);
        const after = seen.get(t.dir) ?? { files: [], error: null };
        seen.set(t.dir, { files: after.files, error: r.ok ? null : r.message });
        if (!r.ok) failed.push(`第 ${i + 1} 处：${r.message}`);
      }),
    );
    logOnce(failed.length ? `异地备份没成功，${failed.sort().join("；")}` : "");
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
  if (isAbsolute(typed)) {
    const probe = { ok: false };
    const answered = await within(ADD_WAIT_MS, stat(typed).then((st) => (probe.ok = st.isDirectory()), () => {}));
    if (!answered) return fail(400, "bad_folder", "这个文件夹一直没有应答。检查 NAS 或共享电脑有没有开机，再试一次。");
    if (!probe.ok) return fail(400, "bad_folder", "找不到这个文件夹。检查有没有写错，或者先在网盘、NAS 上建好。");
  }
  const check = checkFolder(rawDir, "文件夹");
  if (!check.ok) return fail(400, "bad_folder", check.message);
  const dir = basename(check.path) === OFFSITE_SUBDIR ? resolve(check.path, "..") : check.path;
  if (inside(dir, backupDir()) || same(folderOf(dir), backupDir())) return fail(400, "same_place", "这里就是本机备份的位置，换一个别的地方。");
  if (inside(dir, getDataDir())) return fail(400, "same_place", "这里是正在用的数据库，换一个别的地方。");
  if (targets.some((t) => sameText(t.dir, dir) || sameText(t.dir, real(dir)))) return fail(409, "duplicate", "这个文件夹已经在用了。");

  const made = await runBackup(client);
  if (!made.ok) return fail(500, "backup_failed", `备份失败，没有开启：${made.message}`);
  try {
    await mkdir(folderOf(dir), { recursive: true });
  } catch (err) {
    return fail(400, "bad_folder", `文件夹里建不了子文件夹：${(err as NodeJS.ErrnoException).code || String(err)}`);
  }
  const copied = await copyTo(dir, made.file.name);
  if (!copied.ok) return fail(400, "copy_failed", `没有开启：${copied.message}`);
  const drill = await tryRestore(join(folderOf(dir), made.file.name), typedPassword.trim());
  if (!drill.ok) return fail(500, "drill_failed", `没有开启，试恢复没通过：${drill.message}`);
  saveOffsiteTargets([...offsiteTargets(), { dir, verifiedAt: new Date().toISOString() }]);
  seen.delete(dir);
  await look(dir);
  return { ok: true, dir, orders: drill.orders, sameDisk: !check.cloud && onSameDisk(dir) };
}

export function removeOffsite(dir: unknown): boolean {
  const targets = offsiteTargets();
  const next = targets.filter((t) => t.dir !== dir);
  if (next.length === targets.length) return false;
  saveOffsiteTargets(next);
  seen.delete(String(dir));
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
