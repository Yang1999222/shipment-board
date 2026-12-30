import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  completePackage,
  confirmOrderFulfillment,
  createOrder,
  getOrder,
  undoCompletePackage,
  undoConfirmOrderFulfillment,
} from "../../server/services/orders.ts";

describe("§5.4 undo manual complete / fulfillment", () => {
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

  it("undoCompletePackage restores prior stage and reopens order", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-UNDO-COMPLETE-1",
      items: [{ name: "Item", quantity: 1 }],
      package: {
        carrier: "DHL",
        trackingNo: "UNDOCOMP001",
        stage: "in_transit",
      },
      actor: "test",
    });
    const orderId = created.order!.id;
    const pkgId = created.order!.packages![0]!.id;

    const done = await completePackage(db, pkgId, { actor: "test" });
    expect(done.ok).toBe(true);
    expect((await getOrder(db, orderId))?.status).toBe("已签收");

    const undone = await undoCompletePackage(db, pkgId, { actor: "test" });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.restoredStage).toBe("in_transit");
    expect(undone.package?.stage).toBe("in_transit");

    const after = await getOrder(db, orderId);
    expect(after?.status).not.toBe("已签收");
    expect(after?.status).toMatch(/运输|待/);
  });

  it("rejects undo when delivery was not user_complete", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-UNDO-CARRIER-1",
      package: {
        carrier: "UPS",
        trackingNo: "UNDOCARR001",
        stage: "delivered",
      },
      actor: "test",
    });
    const pkgId = created.order!.packages![0]!.id;
    const result = await undoCompletePackage(db, pkgId);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/快递签收的/);
  });

  it("undoConfirmOrderFulfillment clears gate and reopens partial", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-UNDO-FULFILL-1",
      items: [
        { name: "A", quantity: 1 },
        { name: "B", quantity: 1 },
      ],
      package: {
        carrier: "DHL",
        trackingNo: "UNDOFUL001",
        stage: "delivered",
      },
      // 信建的单：可能还有没发的，要人确认一次（人记的单，一个包裹到了就是都到了，见 shopParcels.test.ts）
      actor: "mail_job",
    });
    const orderId = created.order!.id;
    expect((await getOrder(db, orderId))?.status).toBe("部分签收");

    const confirmed = await confirmOrderFulfillment(db, orderId, {
      actor: "test",
    });
    expect(confirmed.ok).toBe(true);
    expect((await getOrder(db, orderId))?.status).toBe("已签收");
    expect((await getOrder(db, orderId))?.fulfillmentConfirmedAt).toBeTruthy();

    const undone = await undoConfirmOrderFulfillment(db, orderId, {
      actor: "test",
    });
    expect(undone.ok).toBe(true);
    const after = await getOrder(db, orderId);
    expect(after?.fulfillmentConfirmedAt).toBeFalsy();
    expect(after?.status).toBe("部分签收");
  });
});
