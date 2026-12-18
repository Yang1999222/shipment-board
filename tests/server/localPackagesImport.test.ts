import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  commitImportBatch,
  previewLocalPackagesImport,
} from "../../server/services/importBatches.ts";
import { listOrders } from "../../server/services/orders.ts";

describe("G3 local_packages import batch", () => {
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

  it("preview + commit creates orders from local drafts", async () => {
    const preview = await previewLocalPackagesImport(
      db,
      [
        {
          id: "local-1",
          platform: "Amazon.co.jp",
          orderNo: "250-LOCAL-BATCH-1",
          trackingNo: "LOCALTRK001",
          carrier: "Yamato",
          itemNote: "local draft item",
          status: "运输中",
        },
        {
          id: "local-2",
          platform: "Amazon.com",
          orderNo: "112-LOCAL-BATCH-2",
          itemNote: "no tracking yet",
          status: "待发货",
        },
      ],
      { actor: "test" },
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.batch.sourceKind).toBe("local_packages");
    expect(preview.summary.create).toBe(2);

    const committed = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: `local-test-${preview.batch.id}`,
      actor: "test",
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(committed.complete).toBe(true);
    expect(committed.created).toBe(2);

    const orders = await listOrders(db);
    expect(
      orders.some((o) => o.orderNo === "250-LOCAL-BATCH-1"),
    ).toBe(true);
    expect(
      orders.some((o) => o.orderNo === "112-LOCAL-BATCH-2"),
    ).toBe(true);
  });
});
