/**
 * 数据完整性自检 at every start: every table in schema.ts exists and every
 * row of it can be read (a full count touches each data page, so a damaged
 * file shows up here instead of on some later click). ~50 ms at 5000 orders.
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

export async function checkDatabase(db: AppDb): Promise<DbCheck> {
  const t0 = Date.now();
  const problems: string[] = [];
  const counts: Record<string, number> = {};
  const tables = schemaTables();
  for (const name of tables) {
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
