import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder, getOrder } from "../../server/services/orders.ts";
import {
  countPendingDeferred,
  enqueueDeferredInbound,
  flushDeferredInbounds,
} from "../../server/services/deferredInbounds.ts";
import { isFreezeExemptPath } from "../../server/services/writeFreeze.ts";

describe("T18 deferred inbounds during write-freeze", () => {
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

  it("freeze exempts webhook and mail sync paths for accept-then-queue", () => {
    expect(isFreezeExemptPath("/api/track/webhook", "POST")).toBe(true);
    expect(isFreezeExemptPath("/api/mail/sync", "POST")).toBe(true);
    expect(isFreezeExemptPath("/api/orders", "POST")).toBe(false);
  });

  it("enqueue webhook then flush applies events without silent loss", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T18-DEFER-1",
      package: {
        carrier: "DHL",
        trackingNo: "T18DEFER001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;

    await enqueueDeferredInbound(db, "track_webhook", {
      trackingNo: "T18DEFER001",
      carrier: "DHL",
      status: "in_transit",
      events: [
        {
          time: "2026-12-01T10:00:00.000Z",
          description: "Deferred scan at hub",
        },
      ],
      source: "generic",
    });

    const pending = await countPendingDeferred(db);
    expect(pending.total).toBeGreaterThanOrEqual(1);
    expect(pending.byKind.track_webhook).toBeGreaterThanOrEqual(1);

    const flush = await flushDeferredInbounds(db, { actor: "test" });
    expect(flush.processed).toBeGreaterThanOrEqual(1);
    expect(flush.remaining).toBe(0);

    const full = await getOrder(db, created.order!.id);
    const events = full?.packageEvents?.find((p) => p.packageId === pkgId);
    expect(
      events?.events.some((e) => e.summary?.includes("Deferred scan")),
    ).toBe(true);
  });
});
