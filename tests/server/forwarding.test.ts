/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.9.0 我的转运：自动认转运商 / 仓库 / 国内段，手动指定，备份。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  consolidationPackages,
  consolidations,
  events,
  orderPackages,
  orders,
  packageLegs,
  packages,
  sourceRecords,
} from "../../server/db/schema.ts";
import { detectForwarder } from "../../server/services/forwarding.ts";
import { exportLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

describe("detectForwarder", () => {
  it("knows the three forwarders by name, not by look-alikes", () => {
    expect(detectForwarder("MyUS 已收到你的包裹")).toBe("myus");
    expect(detectForwarder("myus.com shipment")).toBe("myus");
    expect(detectForwarder("Buy&Ship 英国仓已入库")).toBe("buyandship");
    expect(detectForwarder("buyandship 通知")).toBe("buyandship");
    expect(detectForwarder("JChere 日本代购")).toBe("jchere");
    expect(detectForwarder("museum shipping")).toBeNull();
    expect(detectForwarder("Amazon US")).toBeNull();
    expect(detectForwarder(null)).toBeNull();
  });
});

describe("我的转运", () => {
  let db: AppDb;
  let client: PGlite;
  const id: Record<string, string> = {};

  async function pkg(key: string, fields: Partial<typeof packages.$inferInsert>, platform = "Demo Shop", notes: string | null = null) {
    const [p] = await db.insert(packages).values({ trackingNo: `DEMO-${key}`, stage: "in_transit", ...fields }).returning();
    const [o] = await db.insert(orders).values({ platform, orderNo: `DEMO-O-${key}`, notes }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    id[key] = p!.id;
    return p!.id;
  }

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    await pkg("carrier", { carrier: "MyUS · USPS" });
    await pkg("platform", {}, "JChere");
    const consol = await pkg("consol", {});
    const [c] = await db.insert(consolidations).values({ forwarder: "Buy&Ship", warehouse: "英国仓" }).returning();
    await db.insert(consolidationPackages).values({ consolidationId: c!.id, packageId: consol, role: "inbound" });
    const legs = await pkg("legs", { carrier: "Acme Express", latestSummary: "MyUS 已出库" });
    await db.insert(packageLegs).values([
      { packageId: legs, seq: 1, carrier: "Acme Express", trackingNo: "DEMO-INT-1", destination: "美国特拉华州转运仓" },
      { packageId: legs, seq: 2, carrier: "顺丰", trackingNo: "SF1234567890" },
    ]);
    const mail = await pkg("mail", {});
    const [sr] = await db
      .insert(sourceRecords)
      .values({ source: "manual", externalId: "x1", receivedAt: new Date(), subject: "Buyandship：你的包裹已入库", dedupeKey: "x1" })
      .returning();
    await db.insert(events).values({ objectType: "package", objectId: mail, occurredAt: new Date(), summary: "已入库", sourceRecordId: sr!.id });
    await pkg("unknown", { carrier: "Acme Post" });
  });
  afterAll(async () => {
    await client.close();
  });

  it("recognises forwarder, warehouse and the domestic leg", async () => {
    const r = await call(db, "GET", "/api/forwarding");
    expect(r.status).toBe(200);
    expect(r.json.forwarders.map((f: any) => f.id)).toEqual(["myus", "buyandship", "jchere", "other"]);
    const p = r.json.packages;
    expect(p[id.carrier!]).toMatchObject({ forwarder: "myus", how: "text" });
    expect(p[id.platform!].forwarder).toBe("jchere");
    expect(p[id.consol!]).toMatchObject({ forwarder: "buyandship", how: "consolidation", warehouse: "英国仓" });
    expect(p[id.legs!]).toMatchObject({
      forwarder: "myus",
      warehouse: "美国特拉华州转运仓",
      domesticTrackingNo: "SF1234567890",
      domesticCarrier: "顺丰速运",
    });
    expect(p[id.mail!].forwarder).toBe("buyandship");
    expect(p[id.unknown!]).toBeUndefined();
  });

  it("a manual choice wins, and null goes back to automatic", async () => {
    expect((await call(db, "PUT", `/api/forwarding/${id.unknown}`, { forwarder: "jchere", warehouse: " 日本大阪仓 " })).status).toBe(200);
    expect((await call(db, "PUT", `/api/forwarding/${id.consol}`, { forwarder: "myus" })).status).toBe(200);
    let p = (await call(db, "GET", "/api/forwarding")).json.packages;
    expect(p[id.unknown!]).toMatchObject({ forwarder: "jchere", how: "manual", warehouse: "日本大阪仓" });
    // manual without a warehouse keeps the consolidation's warehouse
    expect(p[id.consol!]).toMatchObject({ forwarder: "myus", how: "manual", warehouse: "英国仓" });

    expect((await call(db, "PUT", `/api/forwarding/${id.consol}`, { forwarder: null })).status).toBe(200);
    p = (await call(db, "GET", "/api/forwarding")).json.packages;
    expect(p[id.consol!]).toMatchObject({ forwarder: "buyandship", how: "consolidation" });

    expect((await call(db, "PUT", `/api/forwarding/${id.unknown}`, { forwarder: "dhl" })).status).toBe(400);
    expect((await call(db, "PUT", `/api/forwarding/${id.unknown}`, { forwarder: "myus", warehouse: 3 })).status).toBe(400);
    expect((await call(db, "PUT", "/api/forwarding/00000000-0000-4000-8000-000000000000", { forwarder: "myus" })).status).toBe(404);
    expect((await call(db, "PUT", "/api/forwarding/nope", { forwarder: "myus" })).status).toBe(404);
  });

  it("manual choices are in the JSON backup", async () => {
    const b = await exportLedgerBackup(db);
    expect(b.packageForwarding).toHaveLength(1);
    expect(b.packageForwarding![0]).toMatchObject({ packageId: id.unknown, forwarder: "jchere" });
  });
});
