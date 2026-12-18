/**
 * B3: the migrated database must contain every table and column declared in
 * server/db/schema.ts, and migrations must be recorded and re-runnable.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import { PgTable as PgTableClass } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import {
  applyMigrations,
  listAppliedMigrations,
  MIGRATIONS,
} from "../../server/db/migrate.ts";
import * as schema from "../../server/db/schema.ts";

describe("schema vs migrations", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
  });

  afterAll(async () => {
    await client.close();
  });

  it("applies every migration once and records it", async () => {
    const first = await applyMigrations(db);
    expect(first).toEqual(MIGRATIONS.map((m) => m.id));
    const second = await applyMigrations(db);
    expect(second).toEqual([]);
    expect(await listAppliedMigrations(db)).toEqual(MIGRATIONS.map((m) => m.id));
  });

  it("migration ids are unique and ordered", () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });

  it("every schema.ts table and column exists in the database", async () => {
    const res = await db.execute(sql`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
    `);
    const rows = (res as unknown as {
      rows: { table_name: string; column_name: string }[];
    }).rows;
    const actual = new Map<string, Set<string>>();
    for (const r of rows) {
      if (!actual.has(r.table_name)) actual.set(r.table_name, new Set());
      actual.get(r.table_name)!.add(r.column_name);
    }

    const missing: string[] = [];
    const tables = Object.values(schema).filter((v) =>
      is(v, PgTableClass),
    ) as PgTable[];
    expect(tables.length).toBeGreaterThan(15);
    for (const table of tables) {
      const cfg = getTableConfig(table);
      const cols = actual.get(cfg.name);
      if (!cols) {
        missing.push(`table ${cfg.name}`);
        continue;
      }
      for (const col of cfg.columns) {
        if (!cols.has(col.name)) missing.push(`${cfg.name}.${col.name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
