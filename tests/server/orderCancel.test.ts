import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  cancelOrder,
  createOrder,
  getOrder,
} from "../../server/services/orders.ts";
import { listAuditLogs } from "../../server/services/auditLogs.ts";

describe("T17 order cancel", () => {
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

  it("cancelOrder marks items/packages and yields 已取消 (not 已签收)", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T17-CANCEL-1",
      items: [
        { name: "A", quantity: 1 },
        { name: "B", quantity: 1 },
      ],
      package: {
        carrier: "DHL",
        trackingNo: "T17CANCEL001",
        stage: "in_transit",
      },
      actor: "test",
    });
    expect(created.conflict).toBeNull();
    const orderId = created.order!.id;

    const cancelled = await cancelOrder(db, orderId, {
      actor: "ops",
      note: "买家取消，无剩余交付",
    });
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.status).toBe("已取消");

    const full = await getOrder(db, orderId);
    expect(full?.status).toBe("已取消");
    expect(full?.packages.every((p) => p.stage === "cancelled")).toBe(true);
    expect(full?.items.every((it) => it.cancelled)).toBe(true);

    const audits = await listAuditLogs(db, {
      action: "order.cancel",
      limit: 10,
    });
    expect(audits.some((a) => a.objectId === orderId)).toBe(true);
  });

  it("T17: delivered package + all items cancelled still 已取消", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-T17-ZERO-1",
      items: [{ name: "Only", quantity: 1 }],
      package: {
        carrier: "UPS",
        trackingNo: "T17ZERO001",
        stage: "delivered",
      },
      actor: "test",
    });
    const orderId = created.order!.id;
    // Without cancel, single-item single-delivered may be 已签收 or 部分签收.
    const before = await getOrder(db, orderId);
    expect(before?.status).not.toBe("已取消");

    const cancelled = await cancelOrder(db, orderId, { actor: "test" });
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.status).toBe("已取消");
    expect((await getOrder(db, orderId))?.status).toBe("已取消");
  });
});
