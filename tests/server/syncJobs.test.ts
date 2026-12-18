import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { notionMirrors } from "../../server/db/schema.ts";
import { createMemoryNotionClient } from "../../server/services/notionClient.ts";
import { runNotionMirrorSync } from "../../server/services/notionSync.ts";
import { createOrder } from "../../server/services/orders.ts";
import {
  claimMirrorLease,
  enqueueNotionMirrorJob,
  recoverExpiredMirrorLeases,
} from "../../server/services/syncJobs.ts";

describe("persistent Notion sync jobs (G1 / T02–T04)", () => {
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

  it("T03: createOrder enqueues mirror intent with target version", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-SYNCJOB-ENQ",
      notes: "enqueue me",
      items: [{ name: "Job Widget" }],
    });
    const orderId = created.order!.id;
    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, orderId));
    expect(mirror?.status).toBe("pending");
    expect(mirror?.targetVersion).toBeGreaterThanOrEqual(1);

    const bumped = await enqueueNotionMirrorJob(db, orderId, {
      targetVersion: 5,
    });
    expect(bumped.ok).toBe(true);
    if (!bumped.ok) return;
    expect(bumped.mirror.targetVersion).toBeGreaterThanOrEqual(5);
  });

  it("recovers expired running leases to pending", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-SYNCJOB-LEASE",
      notes: "lease",
    });
    const orderId = created.order!.id;
    await claimMirrorLease(db, orderId, "worker-a", 1);
    await db
      .update(notionMirrors)
      .set({
        status: "running",
        leaseOwner: "worker-a",
        leaseExpiresAt: new Date(Date.now() - 1000),
      })
      .where(eq(notionMirrors.orderId, orderId));

    const recovered = await recoverExpiredMirrorLeases(db);
    expect(recovered.some((r) => r.orderId === orderId)).toBe(true);
    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, orderId));
    expect(mirror?.status).toBe("pending");
    expect(mirror?.leaseOwner).toBeNull();
  });

  it("T04: uncertain receipt reconciles via findPageByOrderNo (no duplicate page)", async () => {
    const notion = createMemoryNotionClient();
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-SYNCJOB-UNCERTAIN",
      currency: "JPY",
      amount: 42,
      notes: "uncertain drill",
      items: [{ name: "Uncertain Widget" }],
    });
    const orderId = created.order!.id;

    const first = await runNotionMirrorSync(db, {
      mode: "order",
      orderId,
      client: notion,
      actor: "test",
    });
    expect(first.ok).toBe(true);
    expect(notion.pages.size).toBe(1);
    const pageId = [...notion.pages.keys()][0]!;

    // Simulate: remote create succeeded, local receipt lost (no page id saved).
    await db
      .update(notionMirrors)
      .set({
        status: "uncertain",
        notionPageId: null,
        notionUrl: null,
        syncedVersion: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: "receipt_failed:simulated",
      })
      .where(eq(notionMirrors.orderId, orderId));

    const second = await runNotionMirrorSync(db, {
      mode: "order",
      orderId,
      client: notion,
      actor: "test",
    });
    expect(second.ok).toBe(true);
    expect(notion.pages.size).toBe(1);

    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, orderId));
    expect(mirror?.status).toBe("synced");
    expect(mirror?.notionPageId).toBe(pageId);
    expect(mirror?.syncedVersion).toBeGreaterThanOrEqual(1);
  });
});
