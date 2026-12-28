/**
 * Automatic daily backup (方案 16 · E2), taken by the running API.
 *
 * `npm run db:backup` copies the data directory and must run with the API
 * stopped. This one asks the live PGlite for a consistent snapshot
 * (snapshotGzip: a gzip'd tar of the whole database) while it keeps serving,
 * writes it to BACKUP_DIR and keeps the newest BACKUP_KEEP files.
 *
 * With a backup password (备份密码) the file is encrypted: `….tar.gz.enc`
 * (scripts/lib/backupCrypto.mjs).
 *
 * Restore: npm run db:restore -- --from backups/auto/pglite-….tar.gz
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createGzip } from "node:zlib";
import { ENC_SUFFIX, encryptBackup } from "../../scripts/lib/backupCrypto.mjs";
import { readAppSettings } from "./appSettings.ts";
import { msSinceUserRequest } from "../http/activity.ts";
import { removeSync } from "../../scripts/lib/files.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 整库快照，gzip 过的 tar（和以前 `dumpDataDir("gzip")` 同一种文件，恢复不用改）。
 *
 * v2.17.3：以前让 PGlite 自己压缩（JS 里同步压），5000 单 31 MB 时整个看板
 * （连 /api/health）卡约 4 s。现在 PGlite 只导出不压缩的 tar，再按块流过 Node 的
 * zlib（压缩在线程池里做）；也不再整块 `arrayBuffer()`（137 MB 要同步拷 1 s）。
 * 剩下卡的只有 PGlite 自己拼 tar 那一段（约 0.6–2 s，绕不开）。
 *
 * 先 CHECKPOINT 再导出：备份里就带着一个刚落盘的完整状态，不用靠前面的日志补；
 * 日志有损坏时（两个看板同时写过），不落盘的备份会打不开。
 */
export async function snapshotGzip(client: PGlite): Promise<Buffer> {
  await client.query("CHECKPOINT");
  const tar = await client.dumpDataDir("none");
  const chunks: Buffer[] = [];
  await pipeline(
    Readable.fromWeb(tar.stream() as unknown as NodeReadableStream<Uint8Array>),
    createGzip({ level: 6 }),
    async (source: AsyncIterable<Buffer>) => {
      for await (const chunk of source) chunks.push(chunk);
    },
  );
  return Buffer.concat(chunks);
}
const FILE_RE = /^pglite-.+\.tar\.gz(\.enc)?$/;

/** BACKUP_PASSWORD in .env, else the one saved on the settings page, else null (not encrypted). */
export function backupPassword(): string | null {
  const fromEnv = String(process.env.BACKUP_PASSWORD || "").trim();
  return fromEnv || readAppSettings().backup.password || null;
}

export function backupPasswordFromEnv(): boolean {
  return Boolean(String(process.env.BACKUP_PASSWORD || "").trim());
}

const CHECK_SCRIPT = join(here, "../../scripts/check-backup.mjs");
const CHECK_TIMEOUT_MS = 120_000;

/**
 * 试着打开刚写好的备份，单独一个进程做。返回打不开的原因，能打开是 null。
 * 检查本身没跑成（超时、起不了进程）只记日志，不算备份失败。
 */
export function checkBackupFile(file: string, password: string | null): Promise<string | null> {
  return new Promise((done) => {
    const env = { ...process.env, BACKUP_PASSWORD: password ?? "" };
    execFile(process.execPath, ["--no-warnings", CHECK_SCRIPT, file], { env, timeout: CHECK_TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
      try {
        const last = JSON.parse(String(stdout).trim().split("\n").at(-1)!) as { ok: boolean; message?: string };
        done(last.ok ? null : last.message || "打不开");
      } catch {
        console.warn("[backup] 没能检查这份备份：", err ? err.message.split("\n")[0] : "没有结果");
        done(null);
      }
    });
  });
}

export type BackupFile = { name: string; bytes: number; at: string };

export type BackupResult =
  | { ok: true; file: BackupFile; ms: number; pruned: string[] }
  | { ok: false; message: string };

export function backupDir(): string {
  return resolve(process.env.BACKUP_DIR || join(here, "../../backups/auto"));
}

export function backupKeep(): number {
  const n = Number(process.env.BACKUP_KEEP || 14);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 14;
}

export function backupIntervalHours(): number {
  const raw = process.env.BACKUP_INTERVAL_HOURS;
  if (raw === undefined || raw.trim() === "") return 24;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Newest first. */
export function listBackups(dir = backupDir()): BackupFile[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => FILE_RE.test(n));
  } catch {
    return [];
  }
  const out: BackupFile[] = [];
  for (const name of names) {
    try {
      const st = lstatSync(join(dir, name));
      if (st.isSymbolicLink() || !st.isFile()) continue;
      out.push({ name, bytes: st.size, at: st.mtime.toISOString() });
    } catch {
      /* removed meanwhile */
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.name.localeCompare(a.name)));
}

/** v3 异地备份：每日 / 手动备份成功后叫它复制出去（offsiteBackup.ts 设）。 */
let afterBackup: (() => void) | null = null;
export function setAfterBackup(fn: (() => void) | null): void {
  afterBackup = fn;
}

let running: { key: string; promise: Promise<BackupResult> } | null = null;

/**
 * One backup at a time. A second plain call while one runs gets the same
 * result; a labelled one (升级前 / 恢复前 safety backup) waits and takes its own.
 */
export function runBackup(
  client: PGlite,
  opts?: { dir?: string; keep?: number; label?: string },
): Promise<BackupResult> {
  const dir = opts?.dir || backupDir();
  const label = (opts?.label || "").replace(/[^0-9A-Za-z._-]/g, "");
  const key = `${dir}|${label}`;
  if (running && running.key === key && !label) return running.promise;
  const before = running?.promise.catch(() => undefined);
  const promise = (async (): Promise<BackupResult> => {
    if (before) await before;
    const keep = opts?.keep ?? backupKeep();
    const t0 = Date.now();
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const plain = await snapshotGzip(client);
      const password = backupPassword();
      const data = password ? encryptBackup(plain, password) : plain;
      const name = `pglite-${label ? `${label}-` : ""}${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz${password ? ENC_SUFFIX : ""}`;
      // write then rename: a crash mid-write never leaves a file that looks complete
      const tmp = join(dir, `.tmp-${name}`);
      const finalPath = join(dir, name);
      await writeFile(tmp, data, { mode: 0o600 });
      // 打不开的备份等于没有备份：当场试一次，不行就不留，也不删旧的
      const broken = await checkBackupFile(tmp, password);
      if (broken) {
        removeSync(tmp);
        return { ok: false, message: `刚做的备份打不开，没有保留（${broken}）` };
      }
      renameSync(tmp, finalPath);
      try {
        chmodSync(finalPath, 0o600);
      } catch {
        /* Windows */
      }
      const pruned = listBackups(dir)
        .slice(keep)
        .map((f) => {
          removeSync(join(dir, f.name));
          return f.name;
        });
      const at = new Date().toISOString();
      if (!label && !opts?.dir) afterBackup?.();
      return { ok: true, file: { name, bytes: data.length, at }, ms: Date.now() - t0, pruned };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  })().finally(() => {
    if (running?.promise === promise) running = null;
  });
  running = { key, promise };
  return promise;
}

export type BackupSchedule = {
  enabled: boolean;
  everyHours: number;
  nextAt: string | null;
  /** v2.17.3：到点了但有人正在用，等没人用（最多 BACKUP_MAX_DEFER_MS）再备份 */
  waitingForIdle: boolean;
  dir: string;
  keep: number;
  lastError: string | null;
};

/** Set while the scheduler runs, so a manual backup re-times the next one. */
let replanHook: (() => void) | null = null;

export function replanBackup(): void {
  replanHook?.();
}

let schedule: BackupSchedule = {
  enabled: false,
  everyHours: 0,
  nextAt: null,
  waitingForIdle: false,
  dir: "",
  keep: 0,
  lastError: null,
};

export function backupSchedule(): BackupSchedule {
  return { ...schedule, dir: backupDir(), keep: backupKeep() };
}

/** 要在主界面说的事：自动备份上次没成功。成功了就没有。 */
export function autoBackupProblem(): string | null {
  return schedule.lastError ? `自动备份没成功：${schedule.lastError.replace(/[。.]+$/, "")}。` : null;
}

/** 有人用过之后安静多久才备份。 */
export const BACKUP_IDLE_MS = 3 * 60_000;
/** 最多为了等安静推迟多久，过了照样备份（备份不能一直不做）。 */
export const BACKUP_MAX_DEFER_MS = 3 * 3_600_000;
/** 等安静时隔多久再看一次。 */
export const BACKUP_RECHECK_MS = 60_000;

/**
 * 到点了现在能不能备份（v2.17.3）。备份时 PGlite 拼 tar 会占住看板 1 s 多
 * （5000 单），所以有人在用就往后推；从到点算起最多推 maxDeferMs。
 */
export function backupMayRunNow(opts: {
  now: number;
  dueAt: number;
  sinceUserRequestMs: number;
  idleMs?: number;
  maxDeferMs?: number;
}): boolean {
  const idleMs = opts.idleMs ?? BACKUP_IDLE_MS;
  const maxDeferMs = opts.maxDeferMs ?? BACKUP_MAX_DEFER_MS;
  return opts.sinceUserRequestMs >= idleMs || opts.now - opts.dueAt >= maxDeferMs;
}

/**
 * Back up every BACKUP_INTERVAL_HOURS (default 24; 0 = off). The next run is
 * timed from the newest backup file, so restarts do not pile up backups; with
 * none yet the first one runs a minute after start.
 */
export function startBackupScheduler(client: PGlite) {
  const hours = backupIntervalHours();
  if (hours <= 0) {
    console.log("Auto backup disabled (BACKUP_INTERVAL_HOURS=0).");
    schedule = { ...schedule, enabled: false, everyHours: 0, nextAt: null, waitingForIdle: false };
    return { stop() {} };
  }
  const everyMs = hours * 3_600_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  /** 这一次备份本该开始的时间（等安静期间不变）；0 = 没在等。 */
  let dueAt = 0;

  const plan = () => {
    if (stopped) return;
    dueAt = 0;
    const newest = listBackups()[0];
    const lastMs = newest ? Date.parse(newest.at) : 0;
    // 上次没成的半小时后再试，不要一分钟一次地重复
    const delay = Math.min(Math.max(lastMs + everyMs - Date.now(), schedule.lastError ? 30 * 60_000 : 60_000), everyMs);
    schedule = {
      ...schedule,
      enabled: true,
      everyHours: hours,
      nextAt: new Date(Date.now() + delay).toISOString(),
      waitingForIdle: false,
    };
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void tick(), delay);
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped) return;
    const now = Date.now();
    if (!dueAt) dueAt = now;
    if (!backupMayRunNow({ now, dueAt, sinceUserRequestMs: msSinceUserRequest(now) })) {
      schedule = { ...schedule, nextAt: new Date(now + BACKUP_RECHECK_MS).toISOString(), waitingForIdle: true };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), BACKUP_RECHECK_MS);
      timer.unref?.();
      return;
    }
    const result = await runBackup(client);
    if (result.ok) {
      schedule.lastError = null;
      console.log(
        `[backup] ${result.file.name} ${(result.file.bytes / 1e6).toFixed(1)} MB in ${result.ms} ms` +
          (result.pruned.length ? `, removed ${result.pruned.length} old` : ""),
      );
    } else {
      schedule.lastError = result.message;
      console.error("[backup] failed:", result.message);
    }
    plan();
  };

  console.log(
    `Auto backup enabled: every ${hours} h to ${backupDir()}, keeping ${backupKeep()}.`,
  );
  replanHook = plan;
  plan();
  return {
    stop() {
      stopped = true;
      replanHook = null;
      if (timer) clearTimeout(timer);
    },
  };
}
