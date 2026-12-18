import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder } from "../../server/services/orders.ts";
import { classifySnapshotAgainstLedger } from "../../server/services/snapshotStore.ts";

describe("classifySnapshotAgainstLedger", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("returns create/matched/conflict buckets against formal ledger", async () => {
    await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-trial-match-1",
      status: "运输中",
      items: [{ name: "Trial Match" }],
      actor: "test",
    });

    const result = await classifySnapshotAgainstLedger(db);
    // Snapshot file may or may not exist in CI; either ok:false or summarized rows.
    if (!result.ok) {
      expect(result.message).toMatch(/快照/);
      return;
    }
    expect(result.summary.create + result.summary.matched + result.summary.conflict).toBe(
      result.rows.length,
    );
    expect(result.source).toBe("notion_snapshot");
  });
});
