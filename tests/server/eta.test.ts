/** v2.19.0 预计送达：手动设定留住系统日期、锁定后系统新日期另记、恢复系统估算、按历史估算。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, orders, packages } from "../../server/db/schema.ts";
import { applyMailExtractUpdate, createOrder, patchOrderFields } from "../../server/services/orders/writes.ts";
import { MIN_SAMPLES, quantileDays, statsOf } from "../../server/services/eta.ts";
import { call } from "./googleFake.ts";

const DAY = 86_400_000;

describe("quantiles", () => {
  it("interpolates and rounds up to whole days, ignoring outliers", () => {
    expect(quantileDays([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantileDays([10, 20], 0.25)).toBe(13);
    expect(statsOf([1, 2, 3])).toBeNull();
    expect(statsOf([5, 6, 7, 8, 9, 500])).toEqual({ n: 5, p25: 6, p50: 7, p75: 8 });
  });
});

describe("预计送达", () => {
  let db: AppDb;
  let client: PGlite;
  let orderId = "";
  let packageId = "";

  async function delivered(carrier: string, days: number, i: number) {
    const [p] = await db.insert(packages).values({ trackingNo: `DEMO-D-${carrier}-${i}`, carrier, stage: "delivered" }).returning();
    const start = Date.parse("2026-11-01T02:00:00Z");
    await db.insert(events).values([
      { objectType: "package", objectId: p!.id, occurredAt: new Date(start), summary: "已揽收" },
      { objectType: "package", objectId: p!.id, occurredAt: new Date(start + days * DAY), summary: "已签收" },
    ]);
  }

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    for (const [i, d] of [8, 9, 10, 11, 12].entries()) await delivered("Acme Express", d, i);
    for (const [i, d] of [3, 3, 4, 4, 5].entries()) await delivered("Demo Post", d, i);
    const r = await createOrder(db, {
      platform: "Demo Shop",
      orderNo: "DEMO-ETA-1",
      expectedDeliveryDate: "2026-12-14",
      package: { carrier: "Acme Express", trackingNo: "DEMO-ETA-PKG", stage: "in_transit" },
    });
    orderId = r.order!.id;
    packageId = (r as { package: { id: string } }).package.id;
    await db.insert(events).values({ objectType: "package", objectId: packageId, occurredAt: new Date("2026-12-01T02:00:00Z"), summary: "已揽收" });
  });
  afterAll(async () => {
    await client.close();
  });

  it("a new order's date is the system's", async () => {
    const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(o!.systemEta).toBe("2026-12-14");
    const v = (await call(db, "GET", `/api/packages/${packageId}/eta`)).json;
    expect(v).toMatchObject({ eta: "2026-12-14", manual: false, systemEta: "2026-12-14", delivered: false });
  });

  it("estimates from delivered parcels of the same carrier", async () => {
    const v = (await call(db, "GET", `/api/packages/${packageId}/eta`)).json;
    expect(v.estimate).toMatchObject({ basis: "carrier", carrier: "Acme Express", from: "2026-12-10", likely: "2026-12-11", to: "2026-12-12" });
    expect(v.estimate.days).toEqual({ n: 5, p25: 9, p50: 10, p75: 11 });
    expect(v.startedAt).toBe("2026-12-01T02:00:00.000Z");
  });

  it("falls back to all carriers when one carrier has too few parcels", async () => {
    const [p] = await db.insert(packages).values({ trackingNo: "DEMO-RARE", carrier: "Rare Co", stage: "in_transit" }).returning();
    const v = (await call(db, "GET", `/api/packages/${p!.id}/eta`)).json;
    expect(v.estimate.basis).toBe("all");
    expect(v.estimate.days.n).toBe(2 * MIN_SAMPLES);
    expect(v.orderId).toBeNull();
  });

  it("a manual date keeps the system's date, and later system dates are kept too", async () => {
    const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
    const r = await patchOrderFields(db, orderId, { expectedDeliveryDate: "2026-12-16", expectedVersion: o!.rowVersion });
    expect(r.ok).toBe(true);
    let v = (await call(db, "GET", `/api/packages/${packageId}/eta`)).json;
    expect(v).toMatchObject({ eta: "2026-12-16", manual: true, systemEta: "2026-12-14" });
    // 第二次手动改，系统日期不被覆盖
    await patchOrderFields(db, orderId, { expectedDeliveryDate: "2026-12-17" });
    // 邮件来了新日期：页面上的不动，系统日期更新
    await applyMailExtractUpdate(db, orderId, { expectedDeliveryDate: "2026-12-15" });
    v = (await call(db, "GET", `/api/packages/${packageId}/eta`)).json;
    expect(v).toMatchObject({ eta: "2026-12-17", manual: true, systemEta: "2026-12-15" });
  });

  it("restores the system date, unlocks, audits, and checks the row version", async () => {
    const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
    const stale = await call(db, "POST", `/api/orders/${orderId}/eta/restore`, { expectedVersion: o!.rowVersion - 1 });
    expect(stale.status).toBe(409);
    const r = await call(db, "POST", `/api/orders/${orderId}/eta/restore`, { expectedVersion: o!.rowVersion });
    expect(r.json).toEqual({ ok: true, eta: "2026-12-15" });
    const v = (await call(db, "GET", `/api/packages/${packageId}/eta`)).json;
    expect(v).toMatchObject({ eta: "2026-12-15", manual: false });
    const [after] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(after!.rowVersion).toBe(o!.rowVersion + 1);
    expect((await db.select().from(auditLogs)).some((a) => a.action === "order.eta_restore")).toBe(true);
    // 没手动设定时再点：什么都不改
    expect((await call(db, "POST", `/api/orders/${orderId}/eta/restore`, {})).json.eta).toBe("2026-12-15");
    expect((await call(db, "POST", "/api/orders/nope/eta/restore", {})).status).toBe(404);
    expect((await call(db, "GET", "/api/packages/00000000-0000-0000-0000-000000000000/eta")).status).toBe(404);
  });

  it("does not estimate delivered parcels", async () => {
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, packageId));
    const v = (await call(db, "GET", `/api/packages/${packageId}/eta`)).json;
    expect(v).toMatchObject({ delivered: true, estimate: null, usedDays: null });
  });

  it("migration backfills system_eta only for unlocked dates", async () => {
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await mem.db.insert(orders).values([
      { platform: "A", orderNo: "DEMO-B1", expectedDeliveryDate: "2026-12-20" },
      { platform: "A", orderNo: "DEMO-B2", expectedDeliveryDate: "2026-12-21", fieldLocks: { expectedDeliveryDate: { locked: true } } },
    ]);
    await mem.db.execute(sql`UPDATE orders SET system_eta = NULL`);
    await mem.db.execute(sql`DELETE FROM schema_migrations WHERE id = '0013_orders_system_eta'`);
    await applyMigrations(mem.db);
    const got = (await mem.db.select().from(orders)).map((o) => [o.orderNo, o.systemEta]).sort();
    expect(got).toEqual([["DEMO-B1", "2026-12-20"], ["DEMO-B2", null]]);
    await mem.client.close();
  });
});
