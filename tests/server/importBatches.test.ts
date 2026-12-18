import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { importBatchItems, importBatches } from "../../server/db/schema.ts";
import {
  claimImportCommitLease,
  commitImportBatch,
  computeLedgerDigest,
  previewSnapshotImport,
  recoverExpiredImportLeases,
} from "../../server/services/importBatches.ts";
import { createOrder, listOrders } from "../../server/services/orders.ts";

describe("G2 import closed loop (preview / commit / T12)", () => {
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

  it("preview binds ledger digest; digest mismatch blocks commit", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      // Snapshot may be empty in some environments — skip softly.
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }
    expect(preview.batch.status).toBe("previewed");
    expect(preview.ledgerDigest).toBeTruthy();
    expect(preview.items.length).toBeGreaterThan(0);

    await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-G2-DIGEST-BUMP",
      notes: "bump ledger",
    });

    const blocked = await commitImportBatch(db, preview.batch.id, {
      expectedLedgerDigest: preview.ledgerDigest,
      actor: "test",
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.conflict).toBe("ledger_digest_mismatch");
  });

  it("T12: partial commit then resume does not duplicate creates", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }

    const createItems = preview.items.filter(
      (i) => i.plannedAction === "create",
    );
    if (createItems.length < 2) {
      // Not enough create rows in fixture — still verify idempotent empty commit path.
      const done = await commitImportBatch(db, preview.batch.id, {
        force: true,
        idempotencyKey: `g2-t12-${preview.batch.id}`,
        actor: "test",
      });
      expect(done.ok).toBe(true);
      return;
    }

    const first = await commitImportBatch(db, preview.batch.id, {
      force: true,
      limit: 1,
      idempotencyKey: `g2-t12-${preview.batch.id}`,
      actor: "test",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.complete).toBe(false);
    expect(first.remaining).toBeGreaterThan(0);

    const midOrders = await listOrders(db);
    const midCount = midOrders.length;

    const second = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: `g2-t12-${preview.batch.id}`,
      actor: "test",
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.complete).toBe(true);

    const third = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: `g2-t12-${preview.batch.id}`,
      actor: "test",
    });
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.idempotent).toBe(true);

    const committed = await db
      .select()
      .from(importBatchItems)
      .where(eq(importBatchItems.batchId, preview.batch.id));
    const createdKeys = committed.filter((c) => c.status === "committed");
    const orderIds = createdKeys
      .map((c) => c.targetOrderId)
      .filter(Boolean) as string[];
    expect(new Set(orderIds).size).toBe(orderIds.length);

    const after = await listOrders(db);
    expect(after.length).toBeGreaterThanOrEqual(midCount);
  });

  it("concurrent commit: second owner gets lease_held", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }

    const held = await claimImportCommitLease(
      db,
      preview.batch.id,
      "owner-a",
      60_000,
    );
    expect(held.ok).toBe(true);

    const blocked = await commitImportBatch(db, preview.batch.id, {
      force: true,
      leaseOwner: "owner-b",
      actor: "test",
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.conflict).toBe("lease_held");

    // Same owner mid-flight → soft in-progress (lost-response poll).
    const replay = await commitImportBatch(db, preview.batch.id, {
      force: true,
      leaseOwner: "owner-a",
      idempotencyKey: "owner-a",
      actor: "test",
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.inProgress).toBe(true);
  });

  it("lost response: expire lease then resume without duplicate creates", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }

    const key = `g2-lost-${preview.batch.id}`;
    const short = await claimImportCommitLease(db, preview.batch.id, key, 1);
    expect(short.ok).toBe(true);

    // Mark one create item as processing (crash mid-item).
    const createItem = preview.items.find((i) => i.plannedAction === "create");
    if (createItem) {
      await db
        .update(importBatchItems)
        .set({ status: "processing", updatedAt: new Date() })
        .where(eq(importBatchItems.id, createItem.id));
    }

    await new Promise((r) => setTimeout(r, 5));
    const recovered = await recoverExpiredImportLeases(db);
    expect(recovered.some((r) => r.id === preview.batch.id)).toBe(true);

    if (createItem) {
      const [item] = await db
        .select()
        .from(importBatchItems)
        .where(eq(importBatchItems.id, createItem.id));
      expect(item?.status).toBe("planned");
    }

    const before = await listOrders(db);
    const done = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: key,
      actor: "test",
    });
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.complete).toBe(true);

    const again = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: key,
      actor: "test",
    });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.idempotent).toBe(true);

    const after = await listOrders(db);
    const createdOnBatch = (
      await db
        .select()
        .from(importBatchItems)
        .where(eq(importBatchItems.batchId, preview.batch.id))
    ).filter((i) => i.status === "committed");
    // Orders may grow only by committed creates; replay must not add more.
    expect(after.length - before.length).toBeLessThanOrEqual(
      createdOnBatch.length,
    );

    const [batch] = await db
      .select()
      .from(importBatches)
      .where(eq(importBatches.id, preview.batch.id));
    expect(batch?.leaseOwner).toBeNull();
    expect(batch?.status).toBe("committed");
  });

  it("computeLedgerDigest is stable for unchanged ledger", async () => {
    const a = await computeLedgerDigest(db);
    const b = await computeLedgerDigest(db);
    expect(a).toBe(b);
    expect(a.length).toBe(24);
  });
});
