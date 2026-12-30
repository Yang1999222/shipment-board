/**
 * 数据存放位置 (设置页): where the database, settings files and backups live.
 *
 * The choice is kept in a small pointer file that always stays in the project
 * (`data/storage-location.json`, STORAGE_LOCATION_PATH overrides), because it
 * cannot live inside the folder it points to.
 *
 *   data home (dataDir)  ── pglite/                 database
 *                        ├─ app-settings.json       mail, 查件间隔, wizard
 *                        ├─ provider-settings.json  tracking provider keys
 *                        ├─ google.json             Google 连接（v2.7.0）
 *                        ├─ task-sync.json          飞书、Notion 待办对接（v3.5）
 *                        ├─ secret.key              设置页邮箱授权码的加密钥匙（v2.27.0）
 *                        ├─ ai-settings.json        AI 模型设置，Key 加密保存（v2.53.0）
 *                        └─ backups/                automatic backups (unless backupDir is set)
 *
 * The database cannot move while it is open. Saving a new data folder records
 * `pendingMove`; on the next start, before the database opens,
 * applyStorageLocation() copies the old files over (never deletes them),
 * leaves a note in the old folder and switches. A failed copy keeps the old
 * location. The backup folder takes effect at once.
 *
 * Environment variables (.env) always win: PGLITE_DATA_DIR, APP_SETTINGS_PATH,
 * PROVIDER_SETTINGS_PATH, BACKUP_DIR. The page shows those as 「由 .env 设定」.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ownerAlive } from "../scripts/lib/lockOwner.mjs";
import { copySync, removeSync } from "../scripts/lib/files.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The project's own data folder (default home). */
export const DEFAULT_HOME = join(ROOT, "data");
const DEFAULT_BACKUPS = join(ROOT, "backups", "auto");

export type MoveRecord = { from: string; to: string; at: string; ok: boolean; message: string };

export type StorageLocation = {
  /** Custom data home; null = the project's data/ folder. */
  dataDir: string | null;
  /** Custom backup folder; null = <data home>/backups (or backups/auto by default). */
  backupDir: string | null;
  /** Set when the data home changed: copied on the next start. */
  pendingMove: { from: string; to: string; requestedAt: string } | null;
  /** Result of the last move, shown on the settings page. */
  lastMove: MoveRecord | null;
  updatedAt: string | null;
};

export function pointerPath() {
  const fromEnv = String(process.env.STORAGE_LOCATION_PATH || "").trim();
  return resolve(fromEnv || join(DEFAULT_HOME, "storage-location.json"));
}

function empty(): StorageLocation {
  return { dataDir: null, backupDir: null, pendingMove: null, lastMove: null, updatedAt: null };
}

export function readStorageLocation(): StorageLocation {
  const path = pointerPath();
  if (!existsSync(path)) return empty();
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<StorageLocation>;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
    return {
      dataDir: str(raw.dataDir),
      backupDir: str(raw.backupDir),
      pendingMove:
        raw.pendingMove && typeof raw.pendingMove === "object" && str(raw.pendingMove.from) && str(raw.pendingMove.to)
          ? raw.pendingMove
          : null,
      lastMove: raw.lastMove && typeof raw.lastMove === "object" ? raw.lastMove : null,
      updatedAt: str(raw.updatedAt),
    };
  } catch {
    // A damaged pointer must never stop the board: fall back to defaults.
    return empty();
  }
}

function writeStorageLocation(next: StorageLocation) {
  const path = pointerPath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows: mode bits are advisory */
  }
}

// ── which variables came from .env (decided once, before we set any) ─────

const ENV_KEYS = ["PGLITE_DATA_DIR", "APP_SETTINGS_PATH", "PROVIDER_SETTINGS_PATH", "BACKUP_DIR"] as const;
type EnvKey = (typeof ENV_KEYS)[number];
let envLocked: Record<EnvKey, boolean> | null = null;
/** Values we set ourselves, so a later change can update them. */
const ours = new Set<EnvKey>();

function lockedSnapshot(): Record<EnvKey, boolean> {
  if (!envLocked) {
    envLocked = Object.fromEntries(
      ENV_KEYS.map((k) => [k, Boolean(String(process.env[k] || "").trim())]),
    ) as Record<EnvKey, boolean>;
  }
  return envLocked;
}

export function isEnvLocked(key: EnvKey) {
  return lockedSnapshot()[key];
}

function setOurs(key: EnvKey, value: string | null) {
  if (isEnvLocked(key)) return;
  if (value) {
    process.env[key] = value;
    ours.add(key);
  } else if (ours.has(key)) {
    delete process.env[key];
    ours.delete(key);
  }
}

/** Paths inside a data home. */
export function homePaths(home: string) {
  return {
    pglite: join(home, "pglite"),
    appSettings: join(home, "app-settings.json"),
    providerSettings: join(home, "provider-settings.json"),
    backups: home === DEFAULT_HOME ? DEFAULT_BACKUPS : join(home, "backups"),
  };
}

// ── startup: finish a pending move, then point everything at the home ─────

function folderHasFiles(path: string) {
  try {
    return statSync(path).isDirectory() && readdirSync(path).length > 0;
  } catch {
    return false;
  }
}

function lockHeldByOther(pglite: string) {
  try {
    const lock = JSON.parse(readFileSync(`${pglite.replace(/[\\/]+$/, "")}.lock.json`, "utf8")) as { pid?: number; acquiredAt?: string; startedAt?: number };
    return Number(lock.pid) !== process.pid && ownerAlive(lock);
  } catch {
    return false;
  }
}

/** Copy the old home's files into the new one. Never deletes the source. */
export function performMove(from: string, to: string): MoveRecord {
  const at = new Date().toISOString();
  const src = homePaths(from);
  const dst = homePaths(to);
  try {
    if (lockHeldByOther(src.pglite)) {
      return { from, to, at, ok: false, message: "旧位置的数据库还被另一个看板占用，先关掉所有看板窗口再打开。" };
    }
    mkdirSync(to, { recursive: true });
    const copied: string[] = [];
    if (folderHasFiles(src.pglite) && !folderHasFiles(dst.pglite)) {
      // Copy to a temp name first: a half-copied database is never used.
      const tmp = `${dst.pglite}.moving`;
      removeSync(tmp);
      copySync(src.pglite, tmp);
      try {
        chmodSync(tmp, 0o700);
      } catch {
        /* Windows */
      }
      renameSync(tmp, dst.pglite);
      try {
        chmodSync(dst.pglite, 0o700);
      } catch {
        /* Windows */
      }
      copied.push("数据库");
    }
    for (const [file, label] of [
      ["appSettings", "邮箱 / 查件设置"],
      ["providerSettings", "物流供应商设置"],
    ] as const) {
      if (!isEnvLocked(file === "appSettings" ? "APP_SETTINGS_PATH" : "PROVIDER_SETTINGS_PATH")
        && existsSync(src[file]) && !existsSync(dst[file])) {
        copySync(src[file], dst[file]);
        try {
          chmodSync(dst[file], 0o600);
        } catch {
          /* Windows */
        }
        copied.push(label);
      }
    }
    // Google 连接（v2.7.0）跟着设置文件走。
    if (!isEnvLocked("APP_SETTINGS_PATH")) {
      // secret.key（v2.27.0）：设置页邮箱授权码的加密钥匙，不跟着走就解不开
      // ai-settings.json（v2.53.0）：AI 模型设置，Key 也用 secret.key 加密
      for (const name of ["google.json", "google-calendar-state.json", "secret.key", "ai-settings.json", "task-sync.json"]) {
        const a = join(from, name);
        const b = join(to, name);
        if (existsSync(a) && !existsSync(b)) {
          copySync(a, b);
          try {
            chmodSync(b, 0o600);
          } catch {
            /* Windows */
          }
          if (name === "google.json") copied.push("Google 连接");
          if (name === "task-sync.json") copied.push("待办对接");
        }
      }
    }
    // Which version last ran on this data (升级前备份 / 版本记录): it belongs to
    // the database, so it goes along only when the database did.
    const version = join(from, "data-version.json");
    if (copied.includes("数据库") && existsSync(version) && !existsSync(join(to, "data-version.json"))) {
      copySync(version, join(to, "data-version.json"));
      try {
        chmodSync(join(to, "data-version.json"), 0o600);
      } catch {
        /* Windows */
      }
    }
    if (copied.length) {
      try {
        writeFileSync(
          join(from, "数据已搬走.txt"),
          `${at}\n物流看板的数据已复制到：\n${to}\n\n这里的旧文件没有删除。确认新位置一切正常后，可以自己删掉这些旧文件。\n`,
        );
      } catch {
        /* note is best effort */
      }
    }
    return {
      from,
      to,
      at,
      ok: true,
      message: copied.length ? `已复制：${copied.join("、")}` : "新位置已有数据，直接使用，没有复制",
    };
  } catch (err) {
    return { from, to, at, ok: false, message: `复制失败，继续使用旧位置：${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Call once at startup, after .env is loaded and before the database opens.
 * Returns what happened, for the startup log.
 */
export function applyStorageLocation(): { home: string; moved: MoveRecord | null } {
  lockedSnapshot();
  let loc = readStorageLocation();
  let moved: MoveRecord | null = null;
  if (loc.pendingMove && !isEnvLocked("PGLITE_DATA_DIR")) {
    moved = performMove(loc.pendingMove.from, loc.pendingMove.to);
    loc = {
      ...loc,
      // A failed move keeps the old place so the board still opens with its data.
      dataDir: moved.ok ? loc.dataDir : loc.pendingMove.from === DEFAULT_HOME ? null : loc.pendingMove.from,
      pendingMove: null,
      lastMove: moved,
    };
    writeStorageLocation(loc);
  }
  applyPaths(loc);
  return { home: loc.dataDir || DEFAULT_HOME, moved };
}

function applyPaths(loc: StorageLocation) {
  const home = loc.dataDir ? homePaths(loc.dataDir) : null;
  setOurs("PGLITE_DATA_DIR", home?.pglite || null);
  setOurs("APP_SETTINGS_PATH", home?.appSettings || null);
  setOurs("PROVIDER_SETTINGS_PATH", home?.providerSettings || null);
  setOurs("BACKUP_DIR", loc.backupDir || home?.backups || null);
}

// ── validation + saving from the settings page ──────────────────────────

const CLOUD = [
  /onedrive/i,
  /dropbox/i,
  /google ?drive/i,
  /icloud/i,
  /baidunetdisk|百度网盘|百度云/i,
  /nutstore|坚果云/i,
  /seadrive|seafile/i,
  /synology ?drive/i,
  /aliyundrive|阿里云盘/i,
  /weiyun|微云/i,
  /天翼云盘|ecloud/i,
  /wps.?网盘|wpsdrive/i,
  /box sync|box drive/i,
];

/** Folder looks like it is synced by a cloud drive client. */
export function looksLikeCloudFolder(path: string) {
  return CLOUD.some((re) => re.test(path));
}

const SYSTEM = [
  /^[a-z]:[\\/](windows|program files( \(x86\))?|programdata)([\\/]|$)/i,
  /^\/(etc|usr|bin|sbin|proc|sys|dev|boot|lib|lib64|var\/lib|system|library)(\/|$)/i,
];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export type FolderCheck =
  | { ok: true; path: string; cloud: boolean }
  | { ok: false; message: string };

function resolveReal(target: string, depth = 0): string {
  const abs = resolve(target);
  if (depth > 40) throw new Error("路径符号链接层级过多");
  const missing: string[] = [];
  let cur = abs;
  while (true) {
    try {
      const real = realpathSync(cur);
      return missing.length ? join(real, ...missing.reverse()) : real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ELOOP") throw err;
      if (code === "ENOENT" || code === "ENOTDIR") {
        // Resolve dangling symlinks so links targeting forbidden paths are rejected before mkdirSync.
        try {
          if (lstatSync(cur).isSymbolicLink()) {
            const linkTarget = resolve(dirname(cur), readlinkSync(cur));
            const resolvedLink = resolveReal(linkTarget, depth + 1);
            return missing.length ? join(resolvedLink, ...missing.reverse()) : resolvedLink;
          }
        } catch (linkErr) {
          if ((linkErr as NodeJS.ErrnoException).code !== "ENOENT") throw linkErr;
        }
        const parent = dirname(cur);
        if (parent === cur) return abs;
        missing.push(basename(cur));
        cur = parent;
        continue;
      }
      return abs;
    }
  }
}

/** Absolute, outside the project code, not a drive root or system folder, writable. */
export function checkFolder(raw: unknown, label: string): FolderCheck {
  if (typeof raw !== "string") return { ok: false, message: `${label}格式不对` };
  const text = raw.trim().replace(/^"(.*)"$/, "$1");
  if (!text) return { ok: false, message: `请填写${label}` };
  if (text.length > 400 || CONTROL.test(text)) return { ok: false, message: `${label}含有不允许的字符` };
  if (!isAbsolute(text)) return { ok: false, message: `${label}要写完整路径，比如 D:\\物流看板数据` };
  const path = resolve(text);
  let realPath: string;
  let realRoot: string;
  try {
    realPath = resolveReal(path);
    realRoot = resolveReal(ROOT);
  } catch {
    return { ok: false, message: `${label}无法解析符号链接，请换一个文件夹` };
  }
  if (parse(path).root === path || parse(realPath).root === realPath) {
    return { ok: false, message: `${label}不能是整个磁盘的根目录，请在里面建一个文件夹` };
  }
  if (SYSTEM.some((re) => re.test(path) || re.test(realPath))) {
    return { ok: false, message: `${label}不能放在系统文件夹里` };
  }
  if (isInside(path, ROOT) || isInside(realPath, realRoot)) {
    return { ok: false, message: `${label}请选项目文件夹以外的位置（想用项目里的位置就点「恢复默认」）` };
  }
  try {
    mkdirSync(path, { recursive: true });
    const probe = join(path, `.board-write-test-${process.pid}-${randomBytes(6).toString("hex")}`);
    writeFileSync(probe, "ok", { flag: "wx", mode: 0o600 });
    unlinkSync(probe);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return {
      ok: false,
      message:
        code === "EACCES" || code === "EPERM"
          ? `${label}没有写入权限，换一个文件夹`
          : `${label}无法使用：${code || (err instanceof Error ? err.message : String(err))}`,
    };
  }
  return { ok: true, path, cloud: looksLikeCloudFolder(path) || looksLikeCloudFolder(realPath) };
}

function samePath(a: string, b: string) {
  const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

function isInside(child: string, parent: string) {
  const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const rel = relative(norm(parent), norm(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../") && !isAbsolute(rel));
}

export type StorageSaveResult =
  | { ok: true; restartNeeded: boolean; message: string }
  | { ok: false; code?: "cloud" | "has_data" | "env"; message: string };

/**
 * Change the data home and / or backup folder. `null` = default.
 * Absent keys are left alone.
 */
export function saveStorageLocation(input: {
  dataDir?: string | null;
  backupDir?: string | null;
  acceptCloud?: boolean;
  useExisting?: boolean;
}): StorageSaveResult {
  const loc = readStorageLocation();
  const next: StorageLocation = { ...loc };
  const notes: string[] = [];
  let restartNeeded = Boolean(loc.pendingMove);

  if (input.dataDir !== undefined) {
    if (isEnvLocked("PGLITE_DATA_DIR")) {
      return { ok: false, code: "env", message: "数据库位置由 .env 的 PGLITE_DATA_DIR 指定，要在页面上改请先删掉那一行" };
    }
    let target: string | null = null;
    if (input.dataDir !== null) {
      const check = checkFolder(input.dataDir, "数据文件夹");
      if (!check.ok) return check;
      if (check.cloud && !input.acceptCloud) {
        return {
          ok: false,
          code: "cloud",
          message: "这个文件夹看起来在网盘同步目录里。看板运行时一直在写数据库，网盘边写边同步可能把数据库弄坏；而且各种 Key、邮箱授权码、Google 授权的加密钥匙（secret.key）也在数据文件夹里，会和加密后的设置一起同步上去，等于在网盘上没加密。建议数据放本地文件夹，只把「备份文件夹」放网盘。",
        };
      }
      target = check.path;
    }
    // Where the data really is now (a pending move has not run yet), and
    // where it is headed.
    const from = loc.pendingMove?.from || loc.dataDir || DEFAULT_HOME;
    const headed = loc.pendingMove?.to || loc.dataDir || DEFAULT_HOME;
    const to = target || DEFAULT_HOME;
    if (samePath(from, to)) {
      // Back to where the data is: cancel a pending move, nothing to copy.
      next.dataDir = target;
      if (loc.pendingMove) notes.push("已取消搬移，继续用原来的位置");
      next.pendingMove = null;
      restartNeeded = false;
    } else if (!samePath(headed, to)) {
      if (folderHasFiles(homePaths(to).pglite) && !input.useExisting) {
        const old = loc.lastMove?.ok && samePath(loc.lastMove.from, to) ? loc.lastMove : null;
        return {
          ok: false,
          code: "has_data",
          message: old
            ? `这里是 ${old.at.slice(0, 10)} 搬走前留下的旧数据，之后新增和修改的内容都不在里面。改回去会看不到这些新内容；想把现在的数据放回这里，请先把这个文件夹里的 pglite 删掉或改名。`
            : "这个文件夹里已经有一份看板数据库。要改用那一份（比如换电脑后接着用），请确认；否则换一个空文件夹。",
        };
      }
      next.pendingMove = { from, to, requestedAt: new Date().toISOString() };
      next.dataDir = target;
      restartNeeded = true;
      notes.push(
        folderHasFiles(homePaths(to).pglite)
          ? "下次打开看板时改用这个文件夹里已有的数据"
          : "下次打开看板时会把现有数据复制过去（旧文件保留）",
      );
    }
  }

  if (input.backupDir !== undefined) {
    if (isEnvLocked("BACKUP_DIR")) {
      return { ok: false, code: "env", message: "备份位置由 .env 的 BACKUP_DIR 指定，要在页面上改请先删掉那一行" };
    }
    if (input.backupDir === null) {
      next.backupDir = null;
    } else {
      const check = checkFolder(input.backupDir, "备份文件夹");
      if (!check.ok) return check;
      next.backupDir = check.path;
      if (check.cloud) notes.push("备份文件夹在网盘里，备份会自动同步到云端");
    }
  }

  const dataHome = next.pendingMove?.to || next.dataDir || DEFAULT_HOME;
  if (next.backupDir) {
    let realBackup: string;
    let realDataHome: string;
    let realPglite: string;
    try {
      realBackup = resolveReal(next.backupDir);
      realDataHome = resolveReal(dataHome);
      realPglite = resolveReal(homePaths(dataHome).pglite);
    } catch {
      return { ok: false, message: "路径无法解析符号链接，请换一个文件夹" };
    }
    if (isInside(realBackup, realPglite)) {
      return { ok: false, message: "备份文件夹不能放在数据库文件夹里面" };
    }
    if (isInside(realDataHome, realBackup)) {
      return { ok: false, message: "数据文件夹不能放在备份文件夹里面" };
    }
  }

  writeStorageLocation(next);
  // The backup folder applies now; the data home after the restart.
  if (!isEnvLocked("BACKUP_DIR")) {
    const applied = readStorageLocation();
    setOurs(
      "BACKUP_DIR",
      applied.backupDir || (applied.pendingMove ? null : applied.dataDir ? homePaths(applied.dataDir).backups : null),
    );
  }
  const changedData = input.dataDir !== undefined && restartNeeded;
  if (input.backupDir !== undefined) notes.push("备份文件夹已生效");
  return {
    ok: true,
    restartNeeded,
    message: [
      ...notes,
      changedData
        ? "关掉黑色窗口再重新打开看板后生效"
        : restartNeeded
          ? "数据文件夹的搬移还要重启看板后才进行"
          : notes.length
            ? ""
            : "已保存",
    ]
      .filter(Boolean)
      .join("；"),
  };
}

/** What the settings page shows. */
export function storagePayload(currentDataDir: string, currentBackupDir: string) {
  const loc = readStorageLocation();
  return {
    dataDir: {
      // The folder that holds pglite/ (the data home).
      current: dirname(resolve(currentDataDir)),
      database: currentDataDir,
      source: isEnvLocked("PGLITE_DATA_DIR") ? ("env" as const) : loc.dataDir ? ("settings" as const) : ("default" as const),
      cloud: looksLikeCloudFolder(currentDataDir),
    },
    backupDir: {
      current: currentBackupDir,
      source: isEnvLocked("BACKUP_DIR") ? ("env" as const) : loc.backupDir ? ("settings" as const) : ("default" as const),
      cloud: looksLikeCloudFolder(currentBackupDir),
    },
    pending: loc.pendingMove ? { to: loc.pendingMove.to, requestedAt: loc.pendingMove.requestedAt } : null,
    lastMove: loc.lastMove,
    defaultHome: DEFAULT_HOME,
  };
}


/** Tests: forget which variables came from .env and which we set. */
export function resetStorageLocationForTests() {
  envLocked = null;
  ours.clear();
}
