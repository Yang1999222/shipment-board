/** v2.21.0 送达估算：分段、按起运仓 / 承运商筛样本并放宽、近 90 天、预填、运单详情三大段。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, forwardingWarehouses, orderPackages, orders, packageForwarding, packageLegs, packages } from "../../server/db/schema.ts";
import { confidenceOf, estimateDelivery, segmentStats } from "../../server/services/estimator.ts";
import { findMilestones, segmentDays, currentPhase } from "../../src/domain/segments.ts";
import { call } from "./googleFake.ts";

const DAY = 86_400_000;

describe("分段", () => {
  const t = (d: number) => Date.UTC(2026, 10, 1) + d * DAY;
  it("finds the borders from words", () => {
    const m = findMilestones(
      [
        { at: t(0), summary: "Acme Express 已揽收" },
        { at: t(2), summary: "已到达转运仓库，入库完成" },
        { at: t(3.5), summary: "仓库已出库，交航" },
        { at: t(8), summary: "到达宁波口岸，清关中" },
        { at: t(10), summary: "海关放行" },
        { at: t(11), summary: "顺丰 快递员正在派送" },
        { at: t(12), summary: "已签收" },
      ],
      { delivered: true },
    );
    expect(segmentDays(m)).toEqual({ inbound: 2, handover: 1.5, international: 4.5, customs: 2, domestic: 2 });
    expect(currentPhase(m)).toBe("domestic");
  });

  it("uses the legs when the words say nothing", () => {
    const m = findMilestones(
      [
        { at: t(0), summary: "Shipped", legSeq: 1 },
        { at: t(3), summary: "Delivered", legSeq: 1 },
        { at: t(5), summary: "Accepted", legSeq: 2 },
        { at: t(9), summary: "Delivered", legSeq: 2 },
      ],
      { delivered: true },
    );
    expect(m.warehouseIn).toBe(t(3));
    expect(m.depart).toBe(t(5));
    // No customs words: those segments stay unknown instead of guessed.
    expect(segmentDays(m)).toEqual({ inbound: 3, handover: 2 });
  });

  it("knows where a parcel in transit is", () => {
    const m = findMilestones(
      [
        { at: t(0), summary: "已揽收" },
        { at: t(2), summary: "入库" },
        { at: t(3), summary: "出库，航班起飞" },
      ],
      { delivered: false },
    );
    expect(m.end).toBeNull();
    expect(currentPhase(m)).toBe("intl");
    expect(currentPhase(findMilestones([{ at: t(0), summary: "已揽收" }], { delivered: false }))).toBe("warehouse");
  });

  it("allows 0-day segments and needs 3 samples", () => {
    expect(segmentStats([0.1, 0.2])).toBeNull();
    expect(segmentStats([0.1, 0.2, 1.4, 2])).toEqual({ n: 4, p25: 0, p50: 1, p75: 2 });
    expect(confidenceOf({ n: 40, p25: 11, p50: 12, p75: 14 })).toBe("good");
    expect(confidenceOf({ n: 12, p25: 9, p50: 12, p75: 14 })).toBe("fair");
    expect(confidenceOf({ n: 6, p25: 5, p50: 12, p75: 20 })).toBe("rough");
  });
});

describe("送达估算", () => {
  let db: AppDb;
  let client: PGlite;
  const now = Date.now();
  let transitPkg = "";
  let transitOrder = "";
  let seq = 0;

  /** One parcel: forwarding (warehouse + domestic leg) or direct, delivered or in transit. */
  async function parcel(opts: {
    carrier: string;
    forward?: { warehouse: string; domestic?: string };
    endDaysAgo: number;
    spans: [number, number, number, number, number];
    delivered?: boolean;
    upTo?: number;
  }) {
    seq += 1;
    const [o] = await db.insert(orders).values({ platform: "Demo Shop", orderNo: `DEMO-EST-${seq}`, status: "运输中" }).returning();
    const [p] = await db
      .insert(packages)
      .values({ trackingNo: `DEMO-EST-PKG-${seq}`, carrier: opts.forward?.domestic || opts.carrier, stage: opts.delivered === false ? "in_transit" : "delivered" })
      .returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    const total = opts.spans.reduce((a, b) => a + b, 0);
    let at = now - opts.endDaysAgo * DAY - total * DAY;
    const steps = opts.forward
      ? ["Acme 已揽收", "已到达转运仓库，入库完成", "仓库已出库，交航", "到达宁波口岸，清关中", "海关放行", "已签收"]
      : ["已揽收", "运输中", "到达分拨中心", "到达营业点", "派送中", "已签收"];
    let legs: { one: string; two: string | null } | null = null;
    if (opts.forward) {
      await db.insert(packageForwarding).values({ packageId: p!.id, forwarder: "myus", warehouse: opts.forward.warehouse });
      const [l1] = await db.insert(packageLegs).values({ packageId: p!.id, seq: 1, carrier: opts.carrier, trackingNo: `DEMO-EST-PKG-${seq}` }).returning();
      let two: string | null = null;
      if (opts.forward.domestic) {
        const [l2] = await db.insert(packageLegs).values({ packageId: p!.id, seq: 2, carrier: opts.forward.domestic, trackingNo: `DEMO-DOM-${seq}` }).returning();
        two = l2!.id;
      }
      legs = { one: l1!.id, two };
    }
    const upTo = opts.upTo ?? steps.length;
    for (let i = 0; i < upTo; i++) {
      await db.insert(events).values({
        objectType: "package",
        objectId: p!.id,
        packageLegId: legs ? (i >= 4 && legs.two ? legs.two : legs.one) : null,
        occurredAt: new Date(at),
        summary: steps[i]!,
      });
      if (i < 5) at += opts.spans[i]! * DAY;
    }
    return { orderId: o!.id, packageId: p!.id };
  }

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    await db.insert(forwardingWarehouses).values({ code: "WH-DE-01", name: "Acme 特拉华仓", forwarder: "myus", country: "US", city: "Demo City", address: "1 Demo Rd", recipient: "Demo", phone: "000" });
    // 6 forwarding parcels via the Delaware warehouse, Acme Express + SF domestic: 2+1+5+2+2 = 12 days
    for (let i = 0; i < 6; i++) await parcel({ carrier: "Acme Express", forward: { warehouse: "WH-DE-01", domestic: "SF" }, endDaysAgo: 5 + i, spans: [2, 1, 5 + (i % 2), 2, 2] });
    // 6 direct Demo Post parcels: 4 days
    for (let i = 0; i < 6; i++) await parcel({ carrier: "Demo Post", endDaysAgo: 3 + i, spans: [1, 1, 1, 0.5, 0.5] });
    // 5 old Old Air parcels, delivered 200 days ago: only used when nothing recent fits
    for (let i = 0; i < 5; i++) await parcel({ carrier: "Old Air", endDaysAgo: 200 + i, spans: [5, 5, 5, 5, 5] });
    // In transit: in the warehouse leg done, now flying
    const t = await parcel({ carrier: "Acme Express", forward: { warehouse: "WH-DE-01", domestic: "SF" }, endDaysAgo: 0, spans: [2, 1, 30, 2, 2], delivered: false, upTo: 3 });
    transitPkg = t.packageId;
    transitOrder = t.orderId;
  });
  afterAll(async () => {
    await client.close();
  });

  it("estimates from the same warehouse and carriers", async () => {
    const r = await estimateDelivery(db, { origin: "Acme 特拉华仓", carrier: "acme express", domesticCarrier: "SF", shipDate: "2026-12-10" }, now);
    expect(r.basis).toEqual({ used: ["origin", "carrier", "domesticCarrier"], dropped: [], windowDays: 90, n: 6 });
    expect(r.total).toEqual({ n: 6, p25: 12, p50: 13, p75: 13 });
    expect([r.from, r.likely, r.to]).toEqual(["2026-12-22", "2026-12-23", "2026-12-23"]);
    const seg = Object.fromEntries(r.segments.map((s) => [s.key, s.stats && [s.stats.p25, s.stats.p75, s.n]]));
    expect(seg).toEqual({ inbound: [2, 2, 6], handover: [1, 1, 6], international: [5, 6, 6], customs: [2, 2, 6], domestic: [2, 2, 6] });
    expect(r.histogram.reduce((a, b) => a + b.count, 0)).toBe(6);
  });

  it("relaxes the filters when there are too few, and says which", async () => {
    const r = await estimateDelivery(db, { origin: "Acme 特拉华仓", carrier: "Acme Express", domesticCarrier: "JD", shipDate: "2026-12-10" }, now);
    expect(r.basis.dropped).toEqual(["domesticCarrier"]);
    expect(r.basis.n).toBe(6);
    const any = await estimateDelivery(db, { shipDate: "2026-12-10" }, now);
    expect(any.basis).toMatchObject({ used: [], dropped: [], windowDays: 90, n: 12 });
  });

  it("falls back to older history only when the last 90 days have too few", async () => {
    const r = await estimateDelivery(db, { carrier: "Old Air", shipDate: "2026-12-10" }, now);
    expect(r.basis).toMatchObject({ used: ["carrier"], windowDays: null, n: 5 });
    expect(r.total?.p50).toBe(25);
  });

  it("serves options, defaults for a picked order, and the API", async () => {
    const opt = (await call(db, "GET", "/api/estimator/options")).json;
    expect(opt.origins).toEqual([{ value: "Acme 特拉华仓", n: 6 }]);
    expect(opt.carriers.map((c: { value: string }) => c.value)).toEqual(["Acme Express", "Demo Post", "Old Air"]);
    expect(opt.domesticCarriers).toEqual([{ value: "顺丰速运", n: 6 }]);
    expect(opt).toMatchObject({ samples: 17, recentSamples: 12 });

    const d = (await call(db, "GET", `/api/estimator/packages/${transitPkg}`)).json;
    expect(d).toMatchObject({ orderId: transitOrder, carrier: "Acme Express", origin: "Acme 特拉华仓", domesticCarrier: "顺丰速运", delivered: false });
    expect(d.shipDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await call(db, "GET", "/api/estimator/packages/nope")).status).toBe(404);

    const r = await call(db, "POST", "/api/estimator", { origin: d.origin, carrier: d.carrier, domesticCarrier: d.domesticCarrier, shipDate: "2026-12-01" });
    expect(r.json).toMatchObject({ ok: true, likely: "2026-12-14" });
    expect((await call(db, "POST", "/api/estimator", { shipDate: "12/01" })).status).toBe(400);
  });

  it("gives the detail card three phases for a forwarded parcel in transit", async () => {
    const v = (await call(db, "GET", `/api/packages/${transitPkg}/eta`)).json;
    expect(v.phases.map((p: { status: string }) => p.status)).toEqual(["done", "current", "todo"]);
    expect(v.phases[0].days).toMatchObject({ p25: 3, p75: 3 });
    expect(v.phases[1].days).toMatchObject({ p25: 7, p75: 8 });
    expect(v.phases[2].days).toMatchObject({ p25: 2, p75: 2 });
    expect(v.phases[1].usedDays).toBeGreaterThanOrEqual(0);
  });

  it("gives no phases for direct parcels", async () => {
    const direct = await parcel({ carrier: "Demo Post", endDaysAgo: 0, spans: [1, 1, 1, 1, 1], delivered: false, upTo: 2 });
    const v = (await call(db, "GET", `/api/packages/${direct.packageId}/eta`)).json;
    expect(v.phases).toBeNull();
  });
});
