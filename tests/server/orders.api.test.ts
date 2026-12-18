import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  appendPackageEvent,
  createOrder,
  getOrder,
  linkPackage,
  listOrders,
  unlinkPackageFromOrder,
} from "../../server/services/orders.ts";
import type { AppDb } from "../../server/db/client.ts";
import type { PGlite } from "@electric-sql/pglite";

describe("orders service (PGlite)", () => {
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

  it("creates order with package and lists it", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
      currency: "JPY",
      amount: 44000,
      items: [{ name: "Acme Fit Band", quantity: 1 }],
      package: {
        carrier: "ECMS",
        trackingNo: "ESECMJ1090001001",
        stage: "in_transit",
      },
    });
    expect(created.conflict).toBeNull();
    expect(created.order?.mergeKey).toBe("Amazon.co.jp｜250-9001001-1001001");
    expect(created.order?.packages?.length).toBe(1);

    const listed = await listOrders(db, { platform: "Amazon.co.jp" });
    expect(listed.some((o) => o.id === created.order?.id)).toBe(true);
  });

  it("rejects duplicate merge key without auto-merge", async () => {
    const again = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-9001001-1001001",
    });
    expect(again.conflict).toBe("duplicate_merge_key");
  });

  it("links second package and recomputes 部分签收", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-9002002-2002002",
      package: {
        carrier: "ECMS",
        trackingNo: "ESECMJ1090002001",
        stage: "delivered",
      },
    });
    const orderId = created.order!.id;
    await linkPackage(db, orderId, {
      carrier: "ECMS",
      trackingNo: "ESECMJ1090002002",
      stage: "in_transit",
    });
    const full = await getOrder(db, orderId);
    expect(full?.packages.length).toBe(2);
    expect(full?.status).toBe("部分签收");
  });

  it("linkPackage accepts external orderNo as order ref", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-4730893-8253417",
      package: {
        carrier: "Amazon",
        trackingNo: "GARMIN-ORDERS-API-A",
        stage: "pending_ship",
      },
    });
    expect(created.conflict).toBeNull();
    const pkg = await linkPackage(db, "250-4730893-8253417", {
      carrier: "Amazon",
      trackingNo: "GARMIN-ORDERS-API-B",
      stage: "in_transit",
      linkSource: "review",
    });
    expect(pkg?.id).toBeTruthy();
    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.length).toBe(2);
  });

  it("linkPackage reuses same tracking on the order", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-DEDUPE-PKG-1",
      package: {
        carrier: "ECMS",
        trackingNo: "ESECMJ-DEDUPE-1",
        stage: "in_transit",
      },
    });
    expect(created.conflict).toBeNull();
    const firstId = created.package!.id;
    const again = await linkPackage(db, created.order!.id, {
      carrier: "ECMS",
      trackingNo: "ESECMJ-DEDUPE-1",
      stage: "in_transit",
      linkSource: "review",
    });
    expect(again?.id).toBe(firstId);
    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.length).toBe(1);
  });

  it("unlinkPackageFromOrder removes test duplicate packages", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-UNLINK-1",
      package: {
        carrier: "Amazon",
        trackingNo: "KEEP-TRACK-1",
        stage: "in_transit",
      },
    });
    const keepId = created.package!.id;
    const extra = await linkPackage(db, created.order!.id, {
      carrier: "Amazon",
      trackingNo: "DROP-TRACK-1",
      stage: "in_transit",
    });
    const result = await unlinkPackageFromOrder(
      db,
      created.order!.id,
      extra!.id,
    );
    expect(result.ok).toBe(true);
    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.map((p) => p.id)).toEqual([keepId]);
  });

  it("dedupes package events by fingerprint", async () => {
    const created = await createOrder(db, {
      platform: "MyUS",
      orderNo: "SH-9005716",
      package: {
        carrier: "DHL",
        trackingNo: "2769001941",
        stage: "in_transit",
      },
    });
    const packageId = created.package!.id;
    const first = await appendPackageEvent(db, packageId, {
      occurredAt: "2026-11-02T10:00:00.000Z",
      summary: "已揽收",
    });
    const second = await appendPackageEvent(db, packageId, {
      occurredAt: "2026-11-02T10:00:00.000Z",
      summary: "已揽收",
    });
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
  });
});
