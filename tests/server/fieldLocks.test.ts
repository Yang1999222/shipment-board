import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  applyMailExtractUpdate,
  createOrder,
  getOrder,
  patchOrderFields,
} from "../../server/services/orders.ts";
import {
  createReviewItem,
  resolveReviewItem,
} from "../../server/services/reviewItems.ts";

describe("field locks + review version (G1 / T11)", () => {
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

  it("T11: locked notes survive mail re-parse; conflicts recorded", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T11-LOCK-1",
      notes: "初始备注",
      actor: "mail_job", // 金额是信里来的；人填的金额信不能改，见 mailQuantity.test.ts
      amount: 1000,
      currency: "JPY",
      package: {
        carrier: "DHL",
        trackingNo: "T11LOCK001",
        stage: "in_transit",
      },
    });
    const orderId = created.order!.id;

    const patched = await patchOrderFields(db, orderId, {
      notes: "人工锁定品名",
      actor: "tester",
      expectedVersion: 1,
    });
    expect(patched.ok).toBe(true);
    if (!patched.ok) return;
    expect(patched.locked).toContain("notes");

    const mid = await getOrder(db, orderId);
    expect(mid?.notes).toBe("人工锁定品名");
    expect(mid?.rowVersion).toBe(2);
    expect(
      (mid?.fieldLocks as { notes?: { locked?: boolean } } | null)?.notes
        ?.locked,
    ).toBe(true);

    const updated = await applyMailExtractUpdate(db, orderId, {
      notes: "邮件试图改写",
      amount: 9999,
      actor: "mail_job",
      matchReason: "exact_merge_key",
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.skippedLocked).toContain("notes");
    expect(updated.conflicts?.some((c) => c.field === "notes")).toBe(true);

    const after = await getOrder(db, orderId);
    expect(after?.notes).toBe("人工锁定品名");
    expect(String(after?.amount)).toMatch(/9999/);
  });

  it("rejects stale expectedVersion on patch", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T11-VER-1",
      notes: "v1",
    });
    const orderId = created.order!.id;
    const stale = await patchOrderFields(db, orderId, {
      notes: "should fail",
      expectedVersion: 99,
    });
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.conflict).toBe("version_mismatch");
  });

  it("rejects stale expectedVersion on review resolve", async () => {
    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: {
        platform: "Amazon.co.jp",
        orderNo: "250-T11-REV-1",
        package: { carrier: "DHL", trackingNo: "T11REV001" },
      },
    });
    expect(review.rowVersion).toBe(1);

    const stale = await resolveReviewItem(db, review.id, {
      action: "ignore",
      expectedVersion: 0,
    });
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.conflict).toBe("version_mismatch");

    const ok = await resolveReviewItem(db, review.id, {
      action: "ignore",
      expectedVersion: 1,
    });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.item?.rowVersion).toBe(2);
  });
});
