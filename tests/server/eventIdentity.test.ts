import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  appendPackageEvent,
  createOrder,
  getOrder,
} from "../../server/services/orders.ts";

describe("T06 event identity (distinct scans kept)", () => {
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

  it("keeps two scans at same time when summaries differ", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T06-SCANS-1",
      package: {
        carrier: "Yamato",
        trackingNo: "T06SCAN001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    const at = "2026-12-01T08:00:00.000Z";

    const a = await appendPackageEvent(db, pkgId, {
      occurredAt: at,
      summary: "到达转运中心 A 口",
      eventType: "track_poll",
      rawText: "gate-A",
    });
    const b = await appendPackageEvent(db, pkgId, {
      occurredAt: at,
      summary: "到达转运中心 B 口",
      eventType: "track_webhook",
      rawText: "gate-B",
    });
    expect(a.inserted).toBe(true);
    expect(b.inserted).toBe(true);

    const full = await getOrder(db, created.order!.id);
    const events =
      full?.packageEvents?.find((p) => p.packageId === pkgId)?.events || [];
    expect(events.length).toBe(2);
    expect(new Set(events.map((e) => e.fingerprint)).size).toBe(2);
  });
});
