import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { eq } from "drizzle-orm";
import { events } from "../../server/db/schema.ts";
import {
  appendPackageEvent,
  correctPackageStage,
  createOrder,
  getOrder,
} from "../../server/services/orders.ts";
import {
  listPackageLegs,
  openPackageLeg,
  setPackageTracking,
} from "../../server/services/packageLegs.ts";
import { getPackageTrackMeta } from "../../server/services/trackRefresh.ts";

describe("package_legs transport segments", () => {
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

  it("createOrder backfills leg #1; warehouse closes segment; open next leg", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-LEG-1",
      items: [{ name: "Item", quantity: 1 }],
      package: {
        carrier: "Amazon",
        trackingNo: "LEG-MERCHANT-1",
        stage: "in_transit",
      },
      actor: "test",
    });
    const pkgId = created.order!.packages![0]!.id;
    let legs = await listPackageLegs(db, pkgId);
    expect(legs).toHaveLength(1);
    expect(legs[0]!.seq).toBe(1);
    expect(legs[0]!.closedAt).toBeNull();

    await correctPackageStage(db, pkgId, {
      toStage: "at_warehouse",
      reason: "到仓",
      actor: "test",
    });
    legs = await listPackageLegs(db, pkgId);
    expect(legs[0]!.stage).toBe("at_warehouse");
    expect(legs[0]!.closedAt).toBeTruthy();
    expect((await getOrder(db, created.order!.id))?.status).toBe("待集运");

    const next = await openPackageLeg(db, pkgId, {
      carrier: "SF",
      trackingNo: "LEG-FINAL-1",
      stage: "in_transit",
      origin: "warehouse",
      destination: "home",
      actor: "test",
    });
    expect(next.ok).toBe(true);
    legs = await listPackageLegs(db, pkgId);
    expect(legs).toHaveLength(2);
    expect(legs[1]!.trackingNo).toBe("LEG-FINAL-1");
    expect(legs[1]!.closedAt).toBeNull();

    await appendPackageEvent(db, pkgId, {
      occurredAt: "2026-12-04T02:00:00+08:00",
      summary: "末派揽收",
      eventType: "track_poll",
    });
    const tagged = await db
      .select()
      .from(events)
      .where(eq(events.objectId, pkgId));
    expect(tagged.some((e) => e.packageLegId === legs[1]!.id)).toBe(true);
    const meta = await getPackageTrackMeta(db, pkgId);
    expect(
      meta?.recentEvents?.some((e) => e.packageLegId === legs[1]!.id),
    ).toBe(true);

    await correctPackageStage(db, pkgId, {
      toStage: "delivered",
      reason: "末派签收",
      actor: "test",
    });
    legs = await listPackageLegs(db, pkgId);
    expect(legs[1]!.stage).toBe("delivered");
    expect(legs[1]!.closedAt).toBeTruthy();
    expect(legs[0]!.stage).toBe("at_warehouse");
    expect((await getOrder(db, created.order!.id))?.status).toBe("已签收");
  });

  it("setPackageTracking fills a package that has no waybill yet", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-LEG-TRACK-FILL",
      items: [{ name: "NoTrackYet", quantity: 1 }],
      actor: "test",
    });
    const { linkPackage } = await import("../../server/services/orders.ts");
    const blank = await linkPackage(db, created.order!.id, {
      stage: "pending_ship",
      linkSource: "test",
    });
    expect(blank.trackingNo).toBeFalsy();

    const filled = await setPackageTracking(db, blank.id, {
      trackingNo: "ESECMJ-FILL-1",
      carrier: "ECMS",
      actor: "test",
    });
    expect(filled.ok).toBe(true);
    if (!filled.ok) return;
    expect(filled.package.trackingNo).toBe("ESECMJ-FILL-1");
    expect(filled.package.carrier).toBe("ECMS");
    expect(filled.package.stage).toBe("in_transit");

    const legs = await listPackageLegs(db, blank.id);
    const open = legs.find((l) => !l.closedAt) || legs[legs.length - 1]!;
    expect(open.trackingNo).toBe("ESECMJ-FILL-1");
  });
});
