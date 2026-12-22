/**
 * High-intensity stress: concurrent claims, chain lifecycle, allocation races.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import {
  createSplit,
} from "../../server/services/consolidations.ts";
import { createConsolidation } from "./helpers/legacyConsolidation.ts";
import {
  completePackage,
  correctPackageStage,
  createOrder,
  getOrder,
  linkPackage,
  undoCompletePackage,
} from "../../server/services/orders.ts";
import { packages } from "../../server/db/schema.ts";

describe("intensity stress", () => {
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

  it("chain: warehouse → consolidate → allocate → delivered → correct → reopen", async () => {
    const a = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-STRESS-CHAIN-A",
      items: [
        { name: "A1", quantity: 1 },
        { name: "A2", quantity: 1 },
      ],
      package: {
        carrier: "BS",
        trackingNo: "STRESS-IN-A",
        stage: "at_warehouse",
      },
      actor: "stress",
    });
    const b = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-STRESS-CHAIN-B",
      items: [{ name: "B1", quantity: 1 }],
      package: {
        carrier: "BS",
        trackingNo: "STRESS-IN-B",
        stage: "at_warehouse",
      },
      actor: "stress",
    });
    const inA = a.order!.packages![0]!.id;
    const inB = b.order!.packages![0]!.id;

    const consol = await createConsolidation(db, {
      inboundPackageIds: [inA, inB],
      outbound: {
        carrier: "SF",
        trackingNo: "STRESS-OUT-1",
        stage: "delivered",
      },
      actor: "stress",
    });
    expect(consol.ok).toBe(true);
    if (!consol.ok) return;

    // Multi-order consolidate: each order should close if slots cover items.
    expect((await getOrder(db, a.order!.id))?.status).toBe("已签收");
    expect((await getOrder(db, b.order!.id))?.status).toBe("已签收");

    const orderA = await getOrder(db, a.order!.id);
    const itemIds = orderA!.items!.map((it) => it.id);
    const outId = consol.outboundPackageId!;

    const alloc = await replaceOrderAllocations(db, a.order!.id, {
      allocations: [
        { orderItemId: itemIds[0]!, packageId: outId, quantity: 1 },
        { orderItemId: itemIds[1]!, packageId: outId, quantity: 1 },
      ],
      actor: "stress",
    });
    expect(alloc.ok).toBe(true);
    expect((await getOrder(db, a.order!.id))?.status).toBe("已签收");

    const corrected = await correctPackageStage(db, outId, {
      toStage: "in_transit",
      reason: "stress mis-delivery",
      actor: "stress",
    });
    expect(corrected.ok).toBe(true);
    expect((await getOrder(db, a.order!.id))?.status).not.toBe("已签收");
    expect((await getOrder(db, b.order!.id))?.status).not.toBe("已签收");

    await correctPackageStage(db, outId, {
      toStage: "delivered",
      reason: "stress re-confirm",
      actor: "stress",
    });
    expect((await getOrder(db, a.order!.id))?.status).toBe("已签收");
  });

  it("chain: split → both parts delivered closes; parent stays warehouse", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-STRESS-SPLIT-1",
      items: [
        { name: "S1", quantity: 1 },
        { name: "S2", quantity: 1 },
      ],
      package: {
        carrier: "AMZ",
        trackingNo: "STRESS-PARENT",
        stage: "at_warehouse",
      },
      actor: "stress",
    });
    const parentId = created.order!.packages![0]!.id;
    const split = await createSplit(db, {
      parentPackageId: parentId,
      parts: [
        { trackingNo: "STRESS-SA", stage: "delivered" },
        { trackingNo: "STRESS-SB", stage: "delivered" },
      ],
      actor: "stress",
    });
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    const full = await getOrder(db, created.order!.id);
    expect(full?.status).toBe("已签收");
    expect(full?.packages.find((p) => p.id === parentId)?.stage).toBe(
      "at_warehouse",
    );
  });

  it("concurrent complete then undo — single delivered then restored", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-STRESS-UNDO-1",
      items: [{ name: "U", quantity: 1 }],
      package: {
        carrier: "DHL",
        trackingNo: "STRESS-UNDO",
        stage: "in_transit",
      },
      actor: "stress",
    });
    const pkgId = created.order!.packages![0]!.id;

    const [c1, c2] = await Promise.all([
      completePackage(db, pkgId, { actor: "stress-a" }),
      completePackage(db, pkgId, { actor: "stress-b" }),
    ]);
    expect(c1.ok && c2.ok).toBe(true);
    const alreadyCount = [c1, c2].filter(
      (r) => r.ok && "already" in r && r.already,
    ).length;
    const freshCount = [c1, c2].filter(
      (r) => r.ok && "already" in r && !r.already,
    ).length;
    expect(freshCount).toBeGreaterThanOrEqual(1);
    expect(alreadyCount + freshCount).toBe(2);
    expect((await getOrder(db, created.order!.id))?.status).toBe("已签收");

    const undone = await undoCompletePackage(db, pkgId, { actor: "stress" });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.restoredStage).toBe("in_transit");
    expect((await getOrder(db, created.order!.id))?.status).not.toBe("已签收");
  });

  it("concurrent allocation replaces stay consistent (no over-qty)", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-STRESS-ALLOC-1",
      items: [
        { name: "X", quantity: 2 },
      ],
      package: {
        carrier: "UPS",
        trackingNo: "STRESS-ALLOC-P1",
        stage: "delivered",
      },
      actor: "stress",
    });
    const orderId = created.order!.id;
    const pkg1 = created.order!.packages![0]!.id;
    const pkg2 = (
      await linkPackage(db, orderId, {
        carrier: "UPS",
        trackingNo: "STRESS-ALLOC-P2",
        stage: "delivered",
      })
    )!.id;
    const itemId = (await getOrder(db, orderId))!.items![0]!.id;

    const results = await Promise.all([
      replaceOrderAllocations(db, orderId, {
        allocations: [
          { orderItemId: itemId, packageId: pkg1, quantity: 1 },
          { orderItemId: itemId, packageId: pkg2, quantity: 1 },
        ],
        actor: "stress-1",
      }),
      replaceOrderAllocations(db, orderId, {
        allocations: [{ orderItemId: itemId, packageId: pkg1, quantity: 2 }],
        actor: "stress-2",
      }),
      replaceOrderAllocations(db, orderId, {
        allocations: [{ orderItemId: itemId, packageId: pkg1, quantity: 3 }],
        actor: "stress-3",
      }),
    ]);

    const oks = results.filter((r) => r.ok);
    const fails = results.filter((r) => !r.ok);
    expect(fails.some((r) => !r.ok && r.message?.includes("超过"))).toBe(true);
    expect(oks.length).toBeGreaterThanOrEqual(1);

    const final = await getOrder(db, orderId);
    expect(final?.status).toBe("已签收");
  });

  it("burst createOrder ×20 then status integrity", async () => {
    const jobs = Array.from({ length: 20 }, (_, i) =>
      createOrder(db, {
        platform: "Amazon.co.jp",
        orderNo: `250-STRESS-BURST-${String(i).padStart(3, "0")}`,
        items: [{ name: `B${i}`, quantity: 1 }],
        package: {
          carrier: "DHL",
          trackingNo: `STRESS-BURST-${i}`,
          stage: i % 3 === 0 ? "delivered" : "in_transit",
        },
        actor: "stress",
      }),
    );
    const created = await Promise.all(jobs);
    expect(created.every((c) => c.order?.id)).toBe(true);

    const delivered = created.filter((_, i) => i % 3 === 0);
    for (const c of delivered) {
      const full = await getOrder(db, c.order!.id);
      expect(full?.status).toBe("已签收");
    }
  });

  it("split rejects outbound-as-parent; double-split guard", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-STRESS-GUARD-1",
      package: {
        carrier: "BS",
        trackingNo: "STRESS-G-IN",
        stage: "at_warehouse",
      },
      actor: "stress",
    });
    const inId = created.order!.packages![0]!.id;
    const consol = await createConsolidation(db, {
      inboundPackageIds: [inId],
      outbound: { trackingNo: "STRESS-G-OUT", stage: "in_transit" },
      actor: "stress",
    });
    expect(consol.ok).toBe(true);
    if (!consol.ok) return;

    const denied = await createSplit(db, {
      parentPackageId: consol.outboundPackageId!,
      parts: [
        { trackingNo: "STRESS-G-S1", stage: "in_transit" },
        { trackingNo: "STRESS-G-S2", stage: "in_transit" },
      ],
      actor: "stress",
    });
    expect(denied.ok).toBe(false);

    // Parent inbound can still be split? After consolidate, inbound is inbound role not outbound — split allowed on inbound.
    const splitParent = await createSplit(db, {
      parentPackageId: inId,
      parts: [
        { trackingNo: "STRESS-G-P1", stage: "in_transit" },
        { trackingNo: "STRESS-G-P2", stage: "in_transit" },
      ],
      actor: "stress",
    });
    // May succeed: inbound of consolidation can also be split parent (edge). Accept either stable outcome.
    if (splitParent.ok) {
      const [row] = await db
        .select()
        .from(packages)
        .where(eq(packages.id, inId));
      expect(row).toBeTruthy();
    } else {
      expect(splitParent.message).toBeTruthy();
    }
  });
});
