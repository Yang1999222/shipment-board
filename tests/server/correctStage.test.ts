import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  correctPackageStage,
  createOrder,
  getOrder,
} from "../../server/services/orders.ts";

describe("T10 correctPackageStage", () => {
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

  it("auditable regression from delivered reopens order", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T10-CORRECT-1",
      items: [{ name: "X", quantity: 1 }],
      package: {
        carrier: "DHL",
        trackingNo: "T10CORR001",
        stage: "delivered",
      },
      actor: "test",
    });
    const orderId = created.order!.id;
    const pkgId = created.order!.packages![0]!.id;
    expect((await getOrder(db, orderId))?.status).toBe("已签收");

    const missingReason = await correctPackageStage(db, pkgId, {
      toStage: "in_transit",
      reason: "  ",
    });
    expect(missingReason.ok).toBe(false);

    const fixed = await correctPackageStage(db, pkgId, {
      toStage: "in_transit",
      reason: "承运商误标签收",
      actor: "test",
    });
    expect(fixed.ok).toBe(true);
    if (!fixed.ok) return;
    expect(fixed.fromStage).toBe("delivered");
    expect(fixed.toStage).toBe("in_transit");
    expect(fixed.package?.stage).toBe("in_transit");

    const after = await getOrder(db, orderId);
    expect(after?.status).not.toBe("已签收");
  });
});
