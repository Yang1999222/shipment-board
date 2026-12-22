/**
 * 升级更安全: before a new version touches the database (migrations), take a
 * safety snapshot, and remember which version last ran on this data.
 *
 * `<数据文件夹>/data-version.json` = { version, updatedAt, history[] }.
 * A snapshot `safety/pglite-upgrade-<from>-to-<to>-….tar.gz` is taken when
 * the version changed or a migration is about to run, unless the database is
 * brand new. If that backup fails and a migration would run, the start is
 * refused (the data stays as the old version left it).
 * `npm run rollback` puts the code and this snapshot back.
 */
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { getDataDir } from "../db/client.ts";
import { MIGRATIONS } from "../db/migrate.ts";
import { runBackup } from "./autoBackup.ts";
import { SAFETY_KEEP, safetyDir } from "./snapshots.ts";

export type UpgradeStep = {
  from: string | null;
  to: string;
  at: string;
  backup: string | null;
  migrations: string[];
};

export type DataVersion = { version: string; updatedAt: string; history: UpgradeStep[] };

export type UpgradePlan = {
  fresh: boolean;
  from: string | null;
  to: string;
  pending: string[];
  /** Migrations in the database this code does not know (data from a newer version). */
  unknown: string[];
  downgrade: boolean;
  backup: string | null;
};

export class UpgradeBackupError extends Error {}

export function versionPath(): string {
  return join(dirname(resolve(getDataDir())), "data-version.json");
}

export function readDataVersion(): DataVersion | null {
  try {
    const v = JSON.parse(readFileSync(versionPath(), "utf8")) as DataVersion;
    if (!v || typeof v.version !== "string") return null;
    return { version: v.version, updatedAt: String(v.updatedAt || ""), history: Array.isArray(v.history) ? v.history : [] };
  } catch {
    return null;
  }
}

/**
 * -1 / 0 / 1 for dotted numeric versions ("1.10.0" > "1.9.3").
 * 预发布号按 semver：3.0.0-alpha.2 > 3.0.0-alpha.1，且都比正式版 3.0.0 旧。
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", ...pre] = v.split("-");
    return { core: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre.join("-") };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre || !y.pre) return x.pre ? -1 : 1;
  return Math.sign(x.pre.localeCompare(y.pre, "en", { numeric: true }));
}

async function rows<T>(db: AppDb, query: ReturnType<typeof sql>): Promise<T[]> {
  const res = await db.execute(query);
  return ((res as unknown as { rows: T[] }).rows || []) as T[];
}

export async function planUpgrade(db: AppDb, current: string): Promise<Omit<UpgradePlan, "backup">> {
  const [t] = await rows<{ orders: string | null; migrations: string | null }>(
    db,
    sql`SELECT to_regclass('public.orders')::text AS orders, to_regclass('public.schema_migrations')::text AS migrations`,
  );
  const fresh = !t?.orders;
  const applied = t?.migrations
    ? (await rows<{ id: string }>(db, sql`SELECT id FROM schema_migrations`)).map((r) => r.id)
    : [];
  const known = new Set(MIGRATIONS.map((m) => m.id));
  const done = new Set(applied);
  const from = readDataVersion()?.version ?? null;
  return {
    fresh,
    from,
    to: current,
    pending: fresh ? [] : MIGRATIONS.filter((m) => !done.has(m.id)).map((m) => m.id),
    unknown: applied.filter((id) => !known.has(id)),
    downgrade: from !== null && compareVersions(from, current) > 0,
  };
}

/** Call after the database opens and before applyMigrations. */
export async function guardBeforeMigrations(db: AppDb, client: PGlite | null, current: string): Promise<UpgradePlan> {
  const plan = await planUpgrade(db, current);
  const changed = plan.from !== current;
  if (plan.fresh || (!changed && plan.pending.length === 0) || !client) return { ...plan, backup: null };
  const label = `upgrade-${(plan.from ?? "unknown").replace(/[^0-9A-Za-z.-]/g, "")}-to-${current.replace(/[^0-9A-Za-z.-]/g, "")}`;
  const r = await runBackup(client, { dir: safetyDir(), keep: SAFETY_KEEP, label });
  if (!r.ok) {
    if (plan.pending.length) {
      throw new UpgradeBackupError(
        `升级前自动备份失败，为了安全没有升级数据库（数据还是旧版本的样子）：${r.message}。` +
          "请检查备份文件夹是否可写、磁盘是否已满，然后重新打开看板。",
      );
    }
    console.warn(`[upgrade] 升级前备份失败（这次没有数据库改动，继续启动）：${r.message}`);
    return { ...plan, backup: null };
  }
  return { ...plan, backup: r.file.name };
}

/** After migrations succeeded: remember this version ran on this data. */
export function recordDataVersion(plan: UpgradePlan): void {
  const old = readDataVersion();
  if (old && old.version === plan.to && plan.pending.length === 0) return;
  const now = new Date().toISOString();
  const history = old?.history ?? [];
  if (!plan.fresh && (plan.from !== plan.to || plan.pending.length)) {
    history.push({ from: plan.from, to: plan.to, at: now, backup: plan.backup, migrations: plan.pending });
  }
  const next: DataVersion = { version: plan.to, updatedAt: now, history: history.slice(-20) };
  const path = versionPath();
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, path);
  } catch (err) {
    console.warn("[upgrade] 记录数据版本失败：", err);
  }
}
