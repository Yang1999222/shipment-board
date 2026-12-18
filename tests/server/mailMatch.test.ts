import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { sourceRecords } from "../../server/db/schema.ts";
import {
  importManualSources,
  processSourceRecord,
} from "../../server/services/mailIngest.ts";
import { getOrder, listOrders } from "../../server/services/orders.ts";
import { listReviewItems } from "../../server/services/reviewItems.ts";
import { buildTrackingKey } from "../../src/domain/mergeKey.ts";

describe("P2-4 mail match engine", () => {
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

  it("creates on first mail then updates same merge key with new tracking", async () => {
    const first = await importManualSources(db, {
      items: [
        {
          subject: "ご注文の確認 250-9001001-1001001",
          text: "注文番号: 250-9001001-1001001\n商品: Match Test Item\n合計: JPY 1000",
        },
      ],
      process: true,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.actions.some((a) => a.action === "order_created")).toBe(true);

    const ordersAfterCreate = await listOrders(db);
    expect(ordersAfterCreate).toHaveLength(1);
    const orderId = ordersAfterCreate[0]!.id;

    const second = await importManualSources(db, {
      items: [
        {
          subject: "発送のお知らせ｜250-9001001-1001001",
          text: "注文番号: 250-9001001-1001001\n追跡番号: ESECMJ1090001001\n配送業者: ECMS",
        },
      ],
      process: true,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.actions.some((a) => a.action === "order_updated")).toBe(true);

    const ordersAfterUpdate = await listOrders(db);
    expect(ordersAfterUpdate).toHaveLength(1);
    const full = await getOrder(db, orderId);
    expect(full?.packages?.length).toBeGreaterThan(0);
    expect(full?.packages?.[0]?.trackingNo).toBe("ESECMJ1090001001");
    const key = buildTrackingKey("ECMS", "ESECMJ1090001001");
    expect(full?.packages?.[0]?.carrierTrackingKey).toBe(key);
    // Must keep first-mail item/amount; ship notice must not clobber them
    expect(full?.notes).toMatch(/Match Test Item/);
    expect(full?.amount).toBe("1000.0000");
  });

  it("reviews tracking-only Buy&Ship when no existing package hit", async () => {
    const before = (await listReviewItems(db)).length;
    const result = await importManualSources(db, {
      items: [
        {
          subject: "货件可进行集运操作提示｜TBA9001002999",
          text: "运单 TBA9001002999 已到达香港仓库",
        },
      ],
      process: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.actions.some((a) => a.action === "review_enqueued")).toBe(
      true,
    );
    expect((await listReviewItems(db)).length).toBeGreaterThan(before);
  });

  it("updates via tracking fallback when package already linked", async () => {
    // Seed order+package via first mail with keys
    await importManualSources(db, {
      items: [
        {
          subject: "発送｜250-9006006-6006006",
          text: "注文番号: 250-9006006-6006006\n追跡番号: ESECMJ1090006001\nECMS",
        },
      ],
      process: true,
    });
    const orders = await listOrders(db);
    const target = orders.find((o) => o.orderNo === "250-9006006-6006006");
    expect(target).toBeTruthy();
    const countBefore = orders.length;

    // Tracking-only follow-up (no order no) should match package and update
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "manual",
        externalId: "track-only-followup",
        receivedAt: new Date(),
        subject: "配達完了：ESECMJ1090006001",
        rawText: "追跡番号: ESECMJ1090006001\n配達完了\nECMS",
        classification: "tracking",
        processStatus: "pending",
        dedupeKey: "manual｜track-only-followup",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.action).toBe("order_updated");
      expect(result.orderId).toBe(target!.id);
    }
    expect(await listOrders(db)).toHaveLength(countBefore);
  });
});
