import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { notionMirrors } from "../../server/db/schema.ts";
import { createOrder } from "../../server/services/orders.ts";

describe("T03 createOrder commits mirror intent atomically", () => {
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

  it("order row and notion_mirrors intent exist together after create", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T03-TX-1",
      notes: "atomic intent",
      package: {
        carrier: "DHL",
        trackingNo: "T03TX001",
        stage: "pending_ship",
      },
      actor: "test",
    });
    expect(created.conflict).toBeNull();
    const orderId = created.order!.id;

    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, orderId));
    expect(mirror).toBeTruthy();
    expect(["pending", "running", "retry_wait"]).toContain(mirror!.status);
    expect(mirror!.targetVersion).toBeGreaterThanOrEqual(1);
  });
});
