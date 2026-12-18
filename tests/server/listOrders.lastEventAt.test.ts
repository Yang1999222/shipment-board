import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  appendPackageEvent,
  createOrder,
  listOrders,
} from "../../server/services/orders.ts";

describe("listOrders lastEventAt", () => {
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

  it("exposes latest logistics occurredAt on packages", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-LAST-EVENT-1",
      package: {
        carrier: "DHL",
        trackingNo: "MOCKLASTEVENT001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    await appendPackageEvent(db, pkgId, {
      occurredAt: "2026-11-10T04:00:00.000Z",
      summary: "旧节点",
      eventType: "track",
    });
    await appendPackageEvent(db, pkgId, {
      occurredAt: "2026-11-18T09:30:00.000Z",
      summary: "新节点",
      eventType: "track",
    });

    const rows = await listOrders(db);
    const order = rows.find((o) => o.id === created.order!.id);
    expect(order?.packages?.[0]?.lastEventAt).toBe("2026-11-18T09:30:00.000Z");
  });
});
