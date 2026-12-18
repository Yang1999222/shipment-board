/**
 * 核实队列关联后：运单号写进订单（填进空包裹，不另起一个），并立刻查件，
 * 让它马上出现在「物流动态检测」里。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events } from "../../server/db/schema.ts";
import { createOrder, getOrder } from "../../server/services/orders.ts";
import { listPackageLegs } from "../../server/services/packageLegs.ts";
import { createReviewItem, resolveReviewItem } from "../../server/services/reviewItems.ts";
import { refreshPackageTrackAfterLink } from "../../server/services/trackRefresh.ts";
import { describeReviewTrack } from "../../src/lib/reviewApi.ts";

/** Delay (ms) the provider takes; 0 = real speed. */
const slow = vi.hoisted(() => ({ ms: 0 }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../scripts/providers/index.mjs")>();
  return {
    ...real,
    queryWithActiveProvider: async (...args: Parameters<typeof real.queryWithActiveProvider>) => {
      if (slow.ms) await new Promise((r) => setTimeout(r, slow.ms));
      return real.queryWithActiveProvider(...args);
    },
  };
});

async function trackRefreshAudits(db: AppDb, packageId: string) {
  return db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.objectId, packageId), eq(auditLogs.action, "package.track_refresh")));
}

describe("review link → 物流动态", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    vi.stubEnv("TRACK_PROVIDER", "mock");
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  it("fills the order's empty package instead of adding a second one", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-FILL-EMPTY-1",
      package: { carrier: "ECMS", stage: "pending_ship" },
    });
    const order = created.order!;
    const before = await getOrder(db, order.id);
    expect(before?.packages).toHaveLength(1);
    expect(before?.packages[0]?.trackingNo).toBeFalsy();
    const emptyId = before!.packages[0]!.id;

    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: { package: { trackingNo: "ESECMJ9100000001" } },
    });
    const resolved = await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: "250-FILL-EMPTY-1",
    });
    expect(resolved.ok).toBe(true);
    const side = (resolved as { sideEffect?: { packageId?: string } }).sideEffect;
    expect(side?.packageId).toBe(emptyId);

    const after = await getOrder(db, order.id);
    expect(after?.packages).toHaveLength(1);
    expect(after?.packages[0]?.trackingNo).toBe("ESECMJ9100000001");
    expect(after?.packages[0]?.carrier).toBe("ECMS");
    const legs = await listPackageLegs(db, emptyId);
    expect(legs.find((l) => !l.closedAt)?.trackingNo).toBe("ESECMJ9100000001");
  });

  it("still adds a new package when the order's package already has a number", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-FILL-EMPTY-2",
      package: { carrier: "ECMS", trackingNo: "ESECMJ-OLD", stage: "in_transit" },
    });
    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: { package: { trackingNo: "ESECMJ-NEW" } },
    });
    await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: created.order!.id,
    });
    const after = await getOrder(db, created.order!.id);
    expect(after?.packages.map((p) => p.trackingNo).sort()).toEqual(["ESECMJ-NEW", "ESECMJ-OLD"]);
  });

  it("does not fill a package of another carrier", async () => {
    const created = await createOrder(db, {
      platform: "Taobao",
      orderNo: "TB-FILL-EMPTY-3",
      package: { carrier: "顺丰", stage: "pending_ship" },
    });
    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: { package: { carrier: "中通", trackingNo: "ZTO-778899" } },
    });
    await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: created.order!.id,
    });
    const after = await getOrder(db, created.order!.id);
    expect(after?.packages).toHaveLength(2);
  });

  it("queries the linked package at once and stores the events", async () => {
    const created = await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-TRACK-NOW-1" });
    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: { package: { trackingNo: "ESECMJ-TRACK-NOW" } },
    });
    const resolved = await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: created.order!.id,
    });
    const packageId = (resolved as { sideEffect?: { packageId?: string } }).sideEffect!.packageId!;

    const track = await refreshPackageTrackAfterLink(db, packageId, { timeoutMs: 20_000 });
    expect(track.pending).toBe(false);
    expect(track.ok).toBe(true);
    expect("inserted" in track && track.inserted).toBeGreaterThan(0);

    const rows = await db
      .select()
      .from(events)
      .where(and(eq(events.objectId, packageId), eq(events.eventType, "track_poll")));
    expect(rows.length).toBeGreaterThan(0);
    expect(await trackRefreshAudits(db, packageId)).toHaveLength(1);
  });

  it("answers 'pending' when the provider is slow, and finishes in the background", async () => {
    const created = await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-TRACK-SLOW-1" });
    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: { package: { trackingNo: "ESECMJ-TRACK-SLOW" } },
    });
    const resolved = await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: created.order!.id,
    });
    const packageId = (resolved as { sideEffect?: { packageId?: string } }).sideEffect!.packageId!;

    slow.ms = 200;
    const track = await refreshPackageTrackAfterLink(db, packageId, { timeoutMs: 20 });
    slow.ms = 0;
    expect(track.pending).toBe(true);
    // The query keeps going; wait for it so the db is not closed under it.
    for (let i = 0; i < 100 && !(await trackRefreshAudits(db, packageId)).length; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(await trackRefreshAudits(db, packageId)).toHaveLength(1);
  });

  it("never throws when the package is gone", async () => {
    const track = await refreshPackageTrackAfterLink(db, "00000000-0000-0000-0000-000000000000");
    expect(track.ok).toBe(false);
    expect(track.pending).toBe(false);
  });

  it("describes the result for the review queue", () => {
    expect(describeReviewTrack(undefined)).toBe("");
    expect(describeReviewTrack({ ok: true, pending: false, inserted: 3 })).toContain("3 条新轨迹");
    expect(describeReviewTrack({ ok: true, pending: false, inserted: 0 })).toContain("还没有轨迹");
    expect(describeReviewTrack({ ok: true, pending: true })).toContain("后台查询");
    expect(describeReviewTrack({ ok: false, pending: false, message: "鉴权失败" })).toContain("鉴权失败");
    expect(describeReviewTrack({ ok: true, pending: false, cached: true })).toContain("已有轨迹");
  });
});
