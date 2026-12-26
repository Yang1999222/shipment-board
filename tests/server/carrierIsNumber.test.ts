/** v3.10 承运商一格里填成运单号：不再存进去、留空按单号认、旧的能在「数据整理」里改。数据全是编造的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { TidyNames } from "../../shared/contracts/tidyNames.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, orders, packageLegs, packages, stockSettings } from "../../server/db/schema.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";
import { readNextTracking } from "../../server/services/packageLegs.ts";
import { explainContext } from "../../server/services/ai/explain.ts";
import { call } from "./googleFake.ts";

const ORDER = "250-0000001-0000001";
const NO = "ESECMJ0000000001";
let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
}, 60_000);
afterEach(() => client.close());

const newOrder = async (orderNo = ORDER) => (await createOrder(db, { platform: "Amazon.co.jp", orderNo, items: [{ name: "DEMO 保温杯", quantity: 1 }] })).order!.id;
const packageRow = async (id: string) => (await db.select().from(packages).where(eq(packages.id, id)))[0]!;
const legRow = async (id: string) => (await db.select().from(packageLegs).where(eq(packageLegs.packageId, id)))[0]!;
const link = (id: string, body: object) => call(db, "POST", `/api/orders/${id}/packages`, body);
const track = (id: string, body: object) => call(db, "POST", `/api/packages/${id}/tracking`, body);

/** 直接写库，模拟以前存坏的包裹。 */
async function broken(no: string, orderNo = ORDER) {
  const id = await newOrder(orderNo);
  const [p] = await db.insert(packages).values({ carrier: no, trackingNo: no, carrierTrackingKey: `${no.toLowerCase()}｜${no}`, stage: "delivered" }).returning();
  await db.insert(orderPackages).values({ orderId: id, packageId: p!.id });
  await db.insert(packageLegs).values({ packageId: p!.id, seq: 1, carrier: no, trackingNo: no, carrierTrackingKey: p!.carrierTrackingKey, stage: "delivered" });
  return p!.id;
}

describe("手填单号", () => {
  it("没有包裹的单第一次填：承运商留空按单号认，认不出就空着", async () => {
    const a = await link(await newOrder(), { trackingNo: NO, linkSource: "manual" });
    expect(a.status).toBe(201);
    expect(a.json.package).toMatchObject({ carrier: "ECMS", trackingNo: NO, carrierTrackingKey: `ecms｜${NO}` });
    expect(await legRow(a.json.package.id)).toMatchObject({ carrier: "ECMS" });
    const b = await link(await newOrder("250-0000001-0000002"), { trackingNo: "DEMO-UNKNOWN-1", linkSource: "manual" });
    expect(b.json.package.carrier).toBeNull();
  });

  it("填「易客满」存成 ECMS；填成运单号的当没填", async () => {
    const a = (await link(await newOrder(), { trackingNo: NO, carrier: "易客满", linkSource: "manual" })).json.package;
    expect(a.carrier).toBe("ECMS");
    expect((await track(a.id, { trackingNo: NO, carrier: NO.toLowerCase() })).json.package.carrier).toBe("ECMS");
    expect((await track(a.id, { trackingNo: "DEMO-UNKNOWN-1", carrier: "demo unknown 1" })).json.package.carrier).toBeNull();
    expect((await track(a.id, { trackingNo: "DEMO-UNKNOWN-1", carrier: "示例转运" })).json.package.carrier).toBe("示例转运");
    expect(readNextTracking({ trackingNo: NO, carrier: NO })).toEqual({ trackingNo: NO, carrier: "ECMS" });
  });

  it("以前存坏的包裹再存一次单号，承运商就对了；换新单号不带着旧单号", async () => {
    const id = await broken(NO);
    expect((await track(id, { trackingNo: "DEMO-UNKNOWN-1" })).json.package.carrier).toBeNull();
    const again = await broken("ESECMJ0000000002", "250-0000001-0000002");
    expect((await track(again, { trackingNo: "ESECMJ0000000002" })).json.package.carrier).toBe("ECMS");
  });

  it("信里带来的单号不猜承运商，和以前一样", async () => {
    const p = await linkPackage(db, await newOrder(), { trackingNo: NO, linkSource: "auto" });
    expect(p!.carrier).toBeNull();
  });
});

describe("以前存坏的", () => {
  it("读出来不当承运商：运输段、库存、AI 资料里都没有", async () => {
    const id = await broken(NO);
    expect((await call(db, "GET", `/api/packages/${id}/legs`)).json.legs).toMatchObject([{ carrier: null, trackingNo: NO }]);
    const units = (await call(db, "GET", "/api/stock?status=all")).json.units as { carrier: string | null }[];
    expect(units.map((u) => u.carrier)).toEqual([null]);
    expect(await explainContext(db, id)).toMatchObject({ carrier: null, legs: [{ carrier: null }] });
  });

  it("「数据整理」列出来，点了才改：认得出的改成承运商，认不出的清空", async () => {
    const a = await broken(NO);
    const b = await broken("DEMO-UNKNOWN-1", "250-0000001-0000002");
    const changes = ((await call(db, "GET", "/api/tidy/names")).json as TidyNames).changes;
    expect(changes).toHaveLength(2);
    expect(changes).toEqual(expect.arrayContaining([
      { kind: "carrier", from: NO, to: "ECMS", count: 1 },
      { kind: "carrier", from: "DEMO-UNKNOWN-1", to: "", count: 1 },
    ]));
    expect((await packageRow(a)).carrier).toBe(NO);
    expect((await call(db, "POST", "/api/tidy/names", { apply: true })).json).toMatchObject({ ok: true, packages: 2 });
    const fixed = { carrier: "ECMS", carrierTrackingKey: `ecms｜${NO}` };
    expect(await packageRow(a)).toMatchObject(fixed);
    expect(await legRow(a)).toMatchObject(fixed);
    expect(await packageRow(b)).toMatchObject({ carrier: null, trackingNo: "DEMO-UNKNOWN-1" });
    expect(((await call(db, "GET", "/api/tidy/names")).json as TidyNames).changes).toEqual([]);
    expect((await db.select().from(orders))).toHaveLength(2);
  });
});
