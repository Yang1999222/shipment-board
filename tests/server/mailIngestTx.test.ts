/**
 * B1: one mail = one transaction. If a step fails after earlier writes, none of
 * them stay behind and the source record is marked failed for a clean retry.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";

const failAfterInsert = { on: false };

vi.mock("../../server/services/reviewItems.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../server/services/reviewItems.ts")>();
  return {
    ...actual,
    createReviewItem: async (
      ...args: Parameters<typeof actual.createReviewItem>
    ) => {
      const row = await actual.createReviewItem(...args);
      if (failAfterInsert.on) throw new Error("simulated crash after review insert");
      return row;
    },
  };
});

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { sourceRecords, reviewItems } = await import("../../server/db/schema.ts");
const { processSourceRecord, getSourceRecord } = await import(
  "../../server/services/mailIngest.ts"
);

describe("mail ingest transaction", () => {
  let db: Awaited<ReturnType<typeof createMemoryDb>>["db"];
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

  async function insertShippedMail(externalId: string) {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId,
        receivedAt: new Date("2026-12-03T00:00:00.000Z"),
        subject: "已发货：“ELECOM 鼠标”",
        rawText: "您的亚马逊订单已发货，详情请登录账户查看。",
        storageUri: `test://${externalId}`,
        processStatus: "pending",
        dedupeKey: `qq_mail｜${externalId}`,
      })
      .returning();
    return row!;
  }

  it("rolls back the review row and marks the source failed", async () => {
    const row = await insertShippedMail("tx-rollback@local");
    failAfterInsert.on = true;
    const result = await processSourceRecord(db, row.id);
    failAfterInsert.on = false;

    expect(result.ok).toBe(false);
    const reviews = await db.select().from(reviewItems);
    expect(reviews.filter((r) => r.sourceRecordId === row.id)).toHaveLength(0);
    const latest = await getSourceRecord(db, row.id);
    expect(latest?.processStatus).toBe("failed");
  });

  it("a retry after the failure applies exactly once", async () => {
    const [failed] = await db
      .select()
      .from(sourceRecords)
      .where((await import("drizzle-orm")).eq(sourceRecords.externalId, "tx-rollback@local"));
    const retry = await processSourceRecord(db, failed!.id);
    expect(retry.ok).toBe(true);
    if (retry.ok) expect(retry.action).toBe("review_enqueued");
    const reviews = await db.select().from(reviewItems);
    expect(reviews.filter((r) => r.sourceRecordId === failed!.id)).toHaveLength(1);
    const latest = await getSourceRecord(db, failed!.id);
    expect(latest?.processStatus).toBe("processed");
  });
});
