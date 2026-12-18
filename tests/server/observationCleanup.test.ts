import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  getObservationStatus,
  suggestedSnapshotArchivePath,
} from "../../server/services/observationCleanup.ts";
import { createOrder } from "../../server/services/orders.ts";

describe("G5 observation cleanup readiness", () => {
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

  it("reports blockers when ledger empty", async () => {
    const status = await getObservationStatus(db);
    expect(status.checks.some((c) => c.id === "ledger_has_orders")).toBe(true);
    const ledger = status.checks.find((c) => c.id === "ledger_has_orders");
    expect(ledger?.ok).toBe(false);
    expect(status.localStorageKeys).toContain("wuliu-local-packages-v1");
    expect(suggestedSnapshotArchivePath()).toMatch(/orders-.*\.json$/);
  });

  it("ledger_has_orders passes after createOrder", async () => {
    await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-OBS-1",
      actor: "test",
    });
    const status = await getObservationStatus(db);
    expect(
      status.checks.find((c) => c.id === "ledger_has_orders")?.ok,
    ).toBe(true);
    expect(status.ledger.orderCount).toBeGreaterThanOrEqual(1);
  });
});
