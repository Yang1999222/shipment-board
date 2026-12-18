import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  exportLedgerBackup,
  importLedgerBackup,
  spotCheckLedger,
} from "../../server/services/ledgerBackup.ts";
import {
  appendPackageEvent,
  createOrder,
  listOrders,
} from "../../server/services/orders.ts";

describe("ledger backup restore drill", () => {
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

  it("round-trips orders, package links, and timeline into a fresh DB", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-backup-restore-1",
      status: "运输中",
      notes: "Backup Widget",
      items: [{ name: "Backup Widget" }],
      package: { carrier: "DHL", trackingNo: "JDBACKUP001" },
      actor: "test",
    });
    expect(created.conflict).toBeNull();
    const orderId = created.order!.id;
    const pkgId = created.package?.id || created.order!.packages?.[0]?.id;
    expect(pkgId).toBeTruthy();

    await appendPackageEvent(db, pkgId!, {
      occurredAt: "2026-12-01T10:00:00+08:00",
      summary: "已揽收",
      eventType: "track_poll",
    });

    const backup = await exportLedgerBackup(db);
    expect(backup.orders.some((o) => o.id === orderId)).toBe(true);
    expect(backup.packages.some((p) => p.id === pkgId)).toBe(true);
    expect(backup.packageLegs?.some((l) => l.packageId === pkgId)).toBe(true);
    expect(backup.events.length).toBeGreaterThan(0);

    const fresh = await createMemoryDb();
    await applyMigrations(fresh.db);
    const counts = await importLedgerBackup(fresh.db, backup);
    expect(counts.orders).toBeGreaterThanOrEqual(1);
    expect(counts.packages).toBeGreaterThanOrEqual(1);
    expect(counts.packageLegs).toBeGreaterThanOrEqual(1);

    const check = await spotCheckLedger(fresh.db, orderId);
    expect(check.order?.orderNo).toBe("250-backup-restore-1");
    expect(check.packageCount).toBe(1);
    expect(check.eventCount).toBeGreaterThanOrEqual(1);

    const listed = await listOrders(fresh.db);
    expect(listed.some((o) => o.id === orderId)).toBe(true);

    await fresh.client.close();
  });
});
