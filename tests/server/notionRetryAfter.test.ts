import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { notionMirrors } from "../../server/db/schema.ts";
import {
  createMemoryNotionClient,
  NotionHttpError,
  parseRetryAfterMs,
} from "../../server/services/notionClient.ts";
import { createOrder } from "../../server/services/orders.ts";
import { runNotionMirrorSync } from "../../server/services/notionSync.ts";
import { listDueMirrorJobs } from "../../server/services/syncJobs.ts";

describe("G4 Retry-After + due mirror jobs", () => {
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

  it("parseRetryAfterMs reads seconds and HTTP-date", () => {
    expect(parseRetryAfterMs("12")).toBe(12_000);
    expect(parseRetryAfterMs(null)).toBeNull();
    const future = new Date(Date.now() + 30_000).toUTCString();
    const ms = parseRetryAfterMs(future);
    expect(ms).not.toBeNull();
    expect(ms!).toBeGreaterThan(10_000);
    expect(ms!).toBeLessThanOrEqual(3600_000);
  });

  it("429 with Retry-After schedules retry_wait beyond now; not due yet", async () => {
    const notion = createMemoryNotionClient();
    const created = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-G4-RETRY-AFTER",
      actor: "test",
    });
    const originalCreate = notion.createPage.bind(notion);
    notion.createPage = async () => {
      throw new NotionHttpError(429, "rate limited", 120_000);
    };
    void originalCreate;

    const run = await runNotionMirrorSync(db, {
      mode: "order",
      orderId: created.order!.id,
      client: notion,
      actor: "test",
    });
    expect(run.ok).toBe(true);

    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, created.order!.id));
    expect(mirror?.status).toBe("retry_wait");
    expect(mirror?.nextAttemptAt!.getTime()).toBeGreaterThan(
      Date.now() + 60_000,
    );

    const dueNow = await listDueMirrorJobs(db, { now: new Date() });
    expect(dueNow.some((d) => d.orderId === created.order!.id)).toBe(false);

    const dueLater = await listDueMirrorJobs(db, {
      now: new Date(Date.now() + 180_000),
    });
    expect(dueLater.some((d) => d.orderId === created.order!.id)).toBe(true);
  });
});
