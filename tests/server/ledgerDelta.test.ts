import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { exportLedgerDeltaSince } from "../../server/services/ledgerBackup.ts";
import { createOrder } from "../../server/services/orders.ts";

describe("T16 ledger delta since cutover", () => {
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

  it("exports orders created after since timestamp", async () => {
    const before = new Date(Date.now() - 60_000).toISOString();
    await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T16-DELTA-1",
      notes: "post-cutover",
    });

    const delta = await exportLedgerDeltaSince(db, before);
    expect(delta.ok).toBe(true);
    if (!delta.ok) return;
    expect(delta.counts.orders).toBeGreaterThanOrEqual(1);
    expect(
      delta.delta.orders.some((o) => o.orderNo === "250-T16-DELTA-1"),
    ).toBe(true);
    expect(delta.counts.auditLogs).toBeGreaterThanOrEqual(1);
    expect(delta.counts.packageLegs).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(delta.delta.packageLegs)).toBe(true);
    expect(Array.isArray(delta.delta.orderItemAllocations)).toBe(true);
  });

  it("rejects invalid since", async () => {
    const bad = await exportLedgerDeltaSince(db, "not-a-date");
    expect(bad.ok).toBe(false);
  });
});
