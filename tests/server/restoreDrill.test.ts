import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite as PGliteCtor } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import * as schema from "../../server/db/schema.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { notionMirrors } from "../../server/db/schema.ts";
import {
  exportLedgerBackup,
  importLedgerBackup,
  spotCheckLedger,
} from "../../server/services/ledgerBackup.ts";
import {
  confirmOrderFulfillment,
  createOrder,
  patchOrderFields,
} from "../../server/services/orders.ts";
import { freezeWrites, unfreezeWrites } from "../../server/services/writeFreeze.ts";

describe("T15 stop-write + restore drill", () => {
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

  it("restores business links, human locks, fulfillment, and mirror job state", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T15-RESTORE-1",
      notes: "T15 seed",
      items: [
        { name: "A", quantity: 1 },
        { name: "B", quantity: 1 },
      ],
      package: {
        carrier: "DHL",
        trackingNo: "T15RESTORE001",
        stage: "delivered",
      },
      actor: "mail_job",
    });
    const orderId = created.order!.id;
    expect(created.order?.status).toBe("部分签收");

    await patchOrderFields(db, orderId, {
      notes: "人工锁定品名-T15",
      actor: "tester",
    });
    await confirmOrderFulfillment(db, orderId, {
      actor: "tester",
      note: "合箱确认",
    });

    const [mirrorBefore] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, orderId));
    expect(mirrorBefore?.targetVersion).toBeGreaterThanOrEqual(1);

    const freezeDir = mkdtempSync(join(tmpdir(), "t15-freeze-"));
    freezeWrites({ reason: "t15_before_backup", frozenBy: "test" }, freezeDir);
    expect(freezeDir).toBeTruthy();
    unfreezeWrites(freezeDir);
    rmSync(freezeDir, { recursive: true, force: true });
    rmSync(`${freezeDir}.write-freeze.json`, { force: true });

    const backup = await exportLedgerBackup(db);
    const fresh = await createMemoryDb();
    await applyMigrations(fresh.db);
    await importLedgerBackup(fresh.db, backup);

    const check = await spotCheckLedger(fresh.db, orderId);
    expect(check.order?.orderNo).toBe("250-T15-RESTORE-1");
    expect(check.order?.notes).toBe("人工锁定品名-T15");
    expect(check.order?.fulfillmentConfirmedBy).toBe("tester");
    expect(check.order?.status).toBe("已签收");
    expect(
      (check.order?.fieldLocks as { notes?: { locked?: boolean } } | null)
        ?.notes?.locked,
    ).toBe(true);
    expect(check.packageCount).toBe(1);
    expect(check.mirror?.targetVersion).toBeGreaterThanOrEqual(1);

    await fresh.client.close();
  });

  it("directory copy restore into an independent dataDir opens cleanly", async () => {
    const work = mkdtempSync(join(tmpdir(), "t15-dir-"));
    const live = join(work, "live");
    const backup = join(work, "backup");
    const restored = join(work, "restored");
    try {
      const liveClient = new PGliteCtor(live);
      await liveClient.waitReady;
      const liveDb = drizzlePglite({ client: liveClient, schema });
      await applyMigrations(liveDb);
      await createOrder(liveDb, {
        platform: "Amazon.co.jp",
        orderNo: "250-T15-DIR-1",
        notes: "dir drill",
        package: { carrier: "DHL", trackingNo: "T15DIR001", stage: "in_transit" },
      });
      await liveClient.close();

      cpSync(live, backup, { recursive: true });
      cpSync(backup, restored, { recursive: true });

      const restoredClient = new PGliteCtor(restored);
      await restoredClient.waitReady;
      const restoredDb = drizzlePglite({ client: restoredClient, schema });
      const listed = await restoredDb.select().from(schema.orders);
      expect(listed.some((o) => o.orderNo === "250-T15-DIR-1")).toBe(true);
      await restoredClient.close();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
