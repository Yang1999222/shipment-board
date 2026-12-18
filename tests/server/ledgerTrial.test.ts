/** v2.60.1：没有 Notion 快照时试导入分类回 200 + ok:false（工具页不再在控制台报 404）。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { call } from "./googleFake.ts";

describe("GET /api/ledger/trial", () => {
  let db: AppDb;
  let client: PGlite;
  const dir = mkdtempSync(join(tmpdir(), "trial-"));
  const saved = process.env.NOTION_SNAPSHOT_PATH;
  beforeAll(async () => {
    process.env.NOTION_SNAPSHOT_PATH = join(dir, "missing-snapshot.json");
    ({ db, client } = await createMemoryDb());
    await applyMigrations(db);
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.NOTION_SNAPSHOT_PATH;
    else process.env.NOTION_SNAPSHOT_PATH = saved;
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("没有快照：200，ok:false，带说明", async () => {
    const r = await call(db, "GET", "/api/ledger/trial");
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(false);
    expect(String(r.json.message)).toContain("没有可用的 Notion 快照");
  });
});
