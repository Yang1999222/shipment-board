import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  completePackage,
  createOrder,
  getOrder,
} from "../../server/services/orders.ts";

describe("completePackage", () => {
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

  it("marks package delivered and refreshes order status", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-COMPLETE-1",
      package: {
        carrier: "DHL",
        trackingNo: "COMPLETEPKG001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    const first = await completePackage(db, pkgId, { actor: "test" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.already).toBe(false);
    expect(first.package?.stage).toBe("delivered");

    const again = await completePackage(db, pkgId);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.already).toBe(true);

    const full = await getOrder(db, created.order!.id);
    expect(full?.status).toMatch(/签收|delivered|部分/i);
  });
});
