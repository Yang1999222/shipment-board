/** v2.22.0 运输地图接口：起运仓 / 当前位置 / 目的地、经过的地方、状态、最新物流、常用收货城市。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, forwardingWarehouses, orderPackages, orders, packageForwarding, packageLegs, packages } from "../../server/db/schema.ts";
import { mapPhaseOf, nodesOf, transitMap } from "../../server/services/transitMap.ts";
import { placeByKey } from "../../src/domain/places.ts";
import { call } from "./googleFake.ts";

const H = 3_600_000;

describe("运输地图", () => {
  let db: AppDb;
  let client: PGlite;
  const now = Date.now();
  const ids: Record<string, string> = {};

  async function parcel(name: string, opts: { stage?: string; forward?: string; dest?: string; steps: [number, string][]; eta?: string }) {
    const [o] = await db.insert(orders).values({ platform: "Demo Shop", orderNo: `DEMO-MAP-${name}`, status: "运输中", expectedDeliveryDate: opts.eta }).returning();
    const [p] = await db.insert(packages).values({ trackingNo: `DEMO-MAP-${name}`, carrier: "Acme Express", stage: opts.stage || "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    if (opts.forward) await db.insert(packageForwarding).values({ packageId: p!.id, forwarder: "myus", warehouse: opts.forward });
    if (opts.dest) await db.insert(packageLegs).values({ packageId: p!.id, seq: 1, carrier: "Acme Express", trackingNo: `DEMO-MAP-${name}`, destination: opts.dest });
    for (const [hoursAgo, summary] of opts.steps) {
      await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: new Date(now - hoursAgo * H), summary });
    }
    ids[name] = p!.id;
  }

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    await db.insert(forwardingWarehouses).values({ code: "WH-DE-01", name: "Acme 特拉华仓", forwarder: "myus", country: "US", city: "New Castle, Delaware", address: "1 Demo Rd", recipient: "Demo", phone: "000" });
    await parcel("fly", {
      forward: "WH-DE-01",
      steps: [
        [100, "Acme 已揽收"],
        [80, "已到达转运仓库，入库完成"],
        [60, "仓库已出库，交航，发往中国"],
        [50, "Departed NEW YORK JFK"],
        [20, "到达宁波口岸货站"],
        [10, "宁波北仑口岸清关中心，进口清关处理中"],
      ],
    });
    await parcel("home", { dest: "上海市浦东新区", eta: "2026-12-30", steps: [[30, "东京 已揽收"], [0.01, "上海 快递员正在派送"]] }); // 几十秒前：北京时间凌晨跑也算「今天」
    await parcel("lost", { steps: [[5, "包裹处理中"]] });
    await parcel("wait", { forward: "WH-DE-01", steps: [] });
    // delivered: the usual receiving city
    for (const n of ["d1", "d2"]) await parcel(n, { stage: "delivered", steps: [[300, "已揽收"], [200, "宁波 已签收"]] });
    await parcel("d3", { stage: "delivered", steps: [[300, "已揽收"], [250, "杭州 已签收"]] });
    await parcel("gone", { stage: "cancelled", steps: [[1, "上海 已取消"]] });
  });
  afterAll(async () => {
    await client.close();
  });

  it("works out phases from the words", () => {
    const ev = (...s: string[]) => s.map((summary, i) => ({ at: i * H, summary }));
    expect(mapPhaseOf(ev("已揽收"), { forwarded: true, stage: "in_transit" })).toBe("inbound");
    expect(mapPhaseOf(ev("已揽收", "入库完成"), { forwarded: true, stage: "in_transit" })).toBe("warehouse");
    expect(mapPhaseOf(ev("已揽收", "入库", "出库，航班起飞"), { forwarded: true, stage: "in_transit" })).toBe("intl");
    expect(mapPhaseOf(ev("已揽收", "入库", "出库", "清关中"), { forwarded: true, stage: "in_transit" })).toBe("customs");
    expect(mapPhaseOf(ev("已揽收", "运输中"), { forwarded: false, stage: "in_transit" })).toBe("intl");
    // 「放行中」还没放行
    expect(mapPhaseOf(ev("已揽收", "入库", "出库", "宁波 口岸申报放行中，清关中"), { forwarded: true, stage: "in_transit" })).toBe("customs");
    expect(mapPhaseOf(ev("已揽收", "入库", "出库", "清关中", "海关放行"), { forwarded: true, stage: "in_transit" })).toBe("domestic");
    expect(mapPhaseOf(ev("已揽收", "快递员正在派送"), { forwarded: false, stage: "in_transit" })).toBe("domestic");
  });

  it("merges stops at the same place and puts the warehouse first", () => {
    const n = nodesOf(
      [
        { at: 1, summary: "东京 已揽收", raw: null },
        { at: 2, summary: "东京 处理中", raw: null },
        { at: 3, summary: "到达上海", raw: null },
      ],
      placeByKey("delaware"),
    );
    expect(n.map((x) => [x.place, x.summary])).toEqual([
      ["delaware", null],
      ["tokyo", "东京 处理中"],
      ["shanghai", "到达上海"],
    ]);
  });

  it("lists parcels in transit with their places", async () => {
    const r = await call(db, "GET", "/api/transit-map");
    expect(r.status).toBe(200);
    const v = r.json as Awaited<ReturnType<typeof transitMap>>;
    const by = Object.fromEntries(v.packages.map((p) => [p.packageId, p]));
    expect(Object.keys(by).sort()).toEqual([ids.fly, ids.home, ids.lost, ids.wait].sort());
    const fly = by[ids.fly!]!;
    expect(fly).toMatchObject({ origin: "delaware", originName: "Acme 特拉华仓", current: "ningbo", destination: null, phase: "customs", forwarded: true });
    expect(fly.nodes.map((n) => n.place)).toEqual(["delaware", "newyork", "ningbo"]);
    expect(fly.eta).toBeNull(); // only 3 delivered parcels: too few to estimate
    expect(by[ids.home!]).toMatchObject({ origin: "tokyo", current: "shanghai", destination: "shanghai", phase: "domestic", eta: "2026-12-30", etaFrom: null });
    expect(by[ids.lost!]).toMatchObject({ origin: null, current: null, nodes: [] });
    expect(by[ids.wait!]).toMatchObject({ origin: "delaware", current: "delaware", phase: "inbound" });
    expect(v.usualDestination).toBe("ningbo");
    expect(v.recent).toHaveLength(6);
    expect(v.recent[0]).toMatchObject({ packageId: ids.home, place: "shanghai" });
    expect(v.recent.some((e) => e.packageId === ids.gone)).toBe(false);
    expect(v.todayEvents).toBeGreaterThanOrEqual(1);
  });
});
