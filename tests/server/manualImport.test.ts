import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  importManualSources,
  listSourceRecords,
  splitImportBlocks,
} from "../../server/services/mailIngest.ts";
import { listReviewItems } from "../../server/services/reviewItems.ts";

describe("manual import (source_records)", () => {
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

  it("splits blocks on --- and blank lines", () => {
    expect(
      splitImportBlocks("一段甲\n内容\n\n---\n\n一段乙\n更多"),
    ).toHaveLength(2);
  });

  it("imports logistics text into review and dedupes on replay", async () => {
    const text = `已发货：“测试鼠标”
您的亚马逊订单已发货，请留意签收。`;
    const first = await importManualSources(db, {
      items: [{ text }],
      process: true,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.inserted).toBe(1);
    expect(first.processed).toBe(1);

    const reviews = await listReviewItems(db);
    expect(reviews.length).toBeGreaterThan(0);

    const second = await importManualSources(db, {
      items: [{ text }],
      process: true,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.inserted).toBe(0);
    expect(second.duplicates).toBe(1);

    const sources = await listSourceRecords(db, { limit: 20 });
    expect(sources.some((s) => s.source === "manual")).toBe(true);
  });

  it("ignores marketing blocks without creating review", async () => {
    const before = (await listReviewItems(db)).length;
    const result = await importManualSources(db, {
      items: [
        {
          subject: "Up to 25% off AI glasses ends soon",
          text: "Shop deals now. unsubscribe",
        },
      ],
      process: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.inserted).toBe(1);
    expect((await listReviewItems(db)).length).toBe(before);
  });
});
