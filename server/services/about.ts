/**
 * 设置 →「关于与诊断」: version, build, where things are and how big they are.
 *
 * Paths and counts only: no mail address, keys, tokens or order contents, so
 * the text the page builds from this can be pasted into a bug report.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { count } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { getDataDir } from "../db/client.ts";
import { orders, packages } from "../db/schema.ts";
import { canRestart, runsInBackground } from "../lifecycle.ts";
import { activeLogDir, keepDays, listLogFiles } from "../logFile.ts";
import { backupDir, backupSchedule, listBackups } from "./autoBackup.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STARTED_AT = new Date();

let cachedVersion: string | null = null;
/** package.json "version" (semver). */
export function appVersion(): string {
  if (cachedVersion) return cachedVersion;
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: string };
    cachedVersion = String(pkg.version || "0.0.0");
  } catch {
    cachedVersion = "0.0.0";
  }
  return cachedVersion;
}

let cachedBuild: { commit: string | null; date: string | null } | undefined;
/** BUILD_COMMIT (Docker / CI), else the git checkout; null when neither. */
export function buildInfo(): { commit: string | null; date: string | null } {
  if (cachedBuild) return cachedBuild;
  const fromEnv = String(process.env.BUILD_COMMIT || "").trim();
  if (fromEnv) {
    cachedBuild = { commit: fromEnv.slice(0, 12), date: process.env.BUILD_DATE || null };
    return cachedBuild;
  }
  try {
    const out = execFileSync("git", ["log", "-1", "--format=%h %cI"], {
      cwd: ROOT,
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    })
      .toString()
      .trim();
    const [commit, date] = out.split(" ");
    cachedBuild = { commit: commit || null, date: date || null };
  } catch {
    cachedBuild = { commit: null, date: null };
  }
  return cachedBuild;
}

/** Bytes under a folder (no symlinks followed). */
export function folderBytes(dir: string, depth = 0): number {
  if (depth > 8) return 0;
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    try {
      if (e.isDirectory()) total += folderBytes(p, depth + 1);
      else if (e.isFile()) total += statSync(p).size;
    } catch {
      /* removed meanwhile */
    }
  }
  return total;
}

export async function aboutPayload(db: AppDb) {
  const [[o], [p]] = await Promise.all([
    db.select({ n: count() }).from(orders),
    db.select({ n: count() }).from(packages),
  ]);
  const dataDir = resolve(getDataDir());
  const backups = listBackups();
  const logs = activeLogDir();
  const schedule = backupSchedule();
  return {
    ok: true as const,
    app: {
      name: "物流订单看板",
      version: appVersion(),
      ...buildInfo(),
    },
    runtime: {
      node: process.version,
      os: `${platform()} ${release()} (${arch()})`,
      startedAt: STARTED_AT.toISOString(),
      uptimeSec: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      // v2.62.0: started by the launcher (the page can close it), and whether in the background.
      supervised: canRestart(),
      background: runsInBackground(),
    },
    data: {
      database: dataDir,
      databaseBytes: folderBytes(dataDir),
      orders: Number(o?.n ?? 0),
      packages: Number(p?.n ?? 0),
    },
    backups: {
      dir: resolve(backupDir()),
      count: backups.length,
      latest: backups[0] ?? null,
      nextAt: schedule.nextAt ?? null,
    },
    logs: {
      dir: logs,
      keepDays: keepDays(),
      files: logs ? listLogFiles(logs).slice(0, 3) : [],
    },
  };
}
