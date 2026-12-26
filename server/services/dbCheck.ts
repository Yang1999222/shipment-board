/**
 * 数据完整性自检 at every start: every table in schema.ts exists and every
 * row of it can be read (a full count touches each data page, so a damaged
 * file shows up here instead of on some later click). ~50 ms at 5000 orders
 * once the files are cached — but seconds on a hard disk right after the
 * computer starts. So v3.9.1 an ordinary start does {@link quickCheck} first,
 * opens the page, and runs the full check behind it (server/index.ts).
 */
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import type { AppDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";

export type DbCheck = {
  ok: boolean;
  at: string;
  ms: number;
  tables: number;
  orders: number | null;
  packages: number | null;
  problems: string[];
};

let last: DbCheck | null = null;

export function lastDbCheck(): DbCheck | null {
  return last;
}

export function schemaTables(): string[] {
  return Object.values(schema)
    .filter((v) => is(v, PgTable))
    .map((t) => getTableName(t as PgTable))
    .sort();
}

/** 没有这几张，看板什么也显示不了：打开页面之前就要读得出来。 */
const CORE_TABLES = ["orders", "packages", "order_items", "order_packages"];

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? []) as T[];
}

/**
 * 打开页面之前先查的：每张表都在，最要紧的几张每一行都读得出来。
 * 不算完整自检，结果不进 lastDbCheck()。
 */
export async function quickCheck(db: AppDb): Promise<DbCheck> {
  const t0 = Date.now();
  const found = rowsOf<{ name: string }>(
    await db.execute(sql`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`),
  );
  const have = new Set(found.map((r) => r.name));
  const tables = schemaTables();
  const missing = tables.filter((name) => !have.has(name));
  const core = await countTables(db, CORE_TABLES.filter((name) => have.has(name)));
  const problems = [...missing.map((name) => `${name}：表不存在`), ...core.problems];
  return {
    ok: problems.length === 0,
    at: new Date().toISOString(),
    ms: Date.now() - t0,
    tables: tables.length,
    orders: core.counts.orders ?? null,
    packages: core.counts.packages ?? null,
    problems,
  };
}

/**
 * 完整自检。`pause`：每查完一张表等它一下，让页面的请求先走；它返回 false 就不查了
 * （看板正在关），这时返回 null，也不留结果。
 */
export async function checkDatabase(db: AppDb): Promise<DbCheck>;
export async function checkDatabase(db: AppDb, pause: () => Promise<boolean>): Promise<DbCheck | null>;
export async function checkDatabase(db: AppDb, pause?: () => Promise<boolean>): Promise<DbCheck | null> {
  const t0 = Date.now();
  const tables = schemaTables();
  const read = await countTables(db, tables, pause);
  if (!read.finished) return null;
  const { counts, problems } = read;
  last = {
    ok: problems.length === 0,
    at: new Date().toISOString(),
    ms: Date.now() - t0,
    tables: tables.length,
    orders: counts.orders ?? null,
    packages: counts.packages ?? null,
    problems,
  };
  return last;
}

async function countTables(db: AppDb, tables: string[], pause?: () => Promise<boolean>) {
  const problems: string[] = [];
  const counts: Record<string, number> = {};
  for (const name of tables) {
    if (pause && !(await pause())) return { counts, problems, finished: false };
    try {
      const res = await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(name)}`);
      counts[name] = Number((res as unknown as { rows: { n: number }[] }).rows[0]?.n ?? 0);
    } catch (err) {
      // drizzle wraps the driver error ("Failed query: …"); the reason is in cause.
      const inner = err instanceof Error && err.cause instanceof Error ? err.cause : err;
      const msg = inner instanceof Error ? inner.message : String(inner);
      problems.push(`${name}：${/does not exist/.test(msg) ? "表不存在" : `读不出来（${msg.slice(0, 120)}）`}`);
    }
  }
  // 查到一半看板关了，最后那张表是因为关了才读不出来，不算坏
  if (pause && !(await pause())) return { counts, problems, finished: false };
  return { counts, problems, finished: true };
}
