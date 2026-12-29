import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  completePackage,
  confirmOrderFulfillment,
  createOrder,
  getOrder,
} from "../../server/services/orders.ts";

// 信建的单：可能还有没发的，要人确认一次。人记的单，一个包裹到了就是都到了（v3.13.0，shopParcels.test.ts）
describe("fulfillment coverage confirm (G1 / T08)", () => {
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

  it("keeps 部分签收 when items exceed delivered packages", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-FULFILL-2UNITS",
      items: [
        { name: "Item A", quantity: 1 },
        { name: "Item B", quantity: 1 },
      ],
      package: {
        carrier: "DHL",
        trackingNo: "FULFILLCOV001",
        stage: "in_transit",
      },
      actor: "mail_job",
    });
    const pkgId = created.order!.packages![0]!.id;
    const done = await completePackage(db, pkgId, { actor: "test" });
    expect(done.ok).toBe(true);

    const mid = await getOrder(db, created.order!.id);
    expect(mid?.status).toBe("部分签收");
    expect(mid?.fulfillmentConfirmedAt).toBeNull();
  });

  it("confirm-fulfillment unlocks 已签收", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-FULFILL-CONFIRM",
      items: [{ name: "Bundle", quantity: 2 }],
      package: {
        carrier: "DHL",
        trackingNo: "FULFILLCOV002",
        stage: "delivered",
      },
      actor: "mail_job",
    });
    expect(created.order?.status).toBe("部分签收");

    const confirmed = await confirmOrderFulfillment(db, created.order!.id, {
      actor: "tester",
      note: "第二件改合箱",
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.status).toBe("已签收");

    const full = await getOrder(db, created.order!.id);
    expect(full?.status).toBe("已签收");
    expect(full?.fulfillmentConfirmedAt).toBeTruthy();
    expect(full?.fulfillmentConfirmedBy).toBe("tester");
  });
});
