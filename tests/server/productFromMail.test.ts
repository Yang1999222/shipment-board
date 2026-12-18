import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { sourceRecords } from "../../server/db/schema.ts";
import { createOrder, getOrder } from "../../server/services/orders.ts";

describe("enrich order product from mail body", () => {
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

  it("getOrder backfills truncated notes from Amazon mail body", async () => {
    const full =
      "【国内正規品】Acme Racing アクメレーシング TM Sim Hub シム ハブ 最大アドオン4つ接続可能PS4/Xbox One 対応";
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-4965413-3688634",
      notes: "【国内正規品】Acme Racing",
      items: [{ name: "【国内正規品】Acme Racing", quantity: 1 }],
      actor: "test",
    });
    const orderId = created.order!.id;

    await db.insert(sourceRecords).values({
      source: "qq_mail",
      externalId: "test-thrustmaster-full-product",
      receivedAt: new Date(),
      subject: "已发货：“【国内正規品】Acme Racing...”",
      rawText: [
        "订单编号",
        "250-4965413-3688634",
        `* ${full}`,
        "数量: 1",
      ].join("\n"),
      processStatus: "processed",
      dedupeKey: "qq_mail｜test-thrustmaster-full-product",
    });

    const detail = await getOrder(db, orderId);
    expect(detail?.notes).toBe(full);
    expect(detail?.items?.[0]?.name).toBe(full);
  });
});
