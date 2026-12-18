import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { sourceRecords } from "../../server/db/schema.ts";
import {
  sweepUnprocessedSources,
} from "../../server/services/mailIngest.ts";

describe("G4 mail unprocessed source sweep", () => {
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

  it("sweeps pending and stuck processing sources", async () => {
    await db.insert(sourceRecords).values([
      {
        source: "qq_mail",
        externalId: "sweep-pending@local",
        receivedAt: new Date("2026-12-01T00:00:00.000Z"),
        subject: "信用卡账单",
        rawText: "招商银行信用卡还款提醒",
        storageUri: "test://sweep-pending",
        classification: "payment",
        processStatus: "pending",
        dedupeKey: "qq_mail｜sweep-pending@local",
      },
      {
        source: "qq_mail",
        externalId: "sweep-processing@local",
        receivedAt: new Date("2026-12-01T01:00:00.000Z"),
        subject: "支付通知",
        rawText: "您的订单已支付成功（非物流）",
        storageUri: "test://sweep-processing",
        classification: "payment",
        processStatus: "processing",
        dedupeKey: "qq_mail｜sweep-processing@local",
      },
    ]);

    const sweep = await sweepUnprocessedSources(db, {
      limit: 20,
      actor: "test",
    });
    expect(sweep.scanned).toBeGreaterThanOrEqual(2);
    expect(sweep.processed).toBeGreaterThanOrEqual(2);

    const rows = await db
      .select()
      .from(sourceRecords)
      .where(eq(sourceRecords.source, "qq_mail"));
    const ours = rows.filter((r) =>
      String(r.externalId).startsWith("sweep-"),
    );
    expect(ours.every((r) => r.processStatus === "ignored")).toBe(true);
  });
});
