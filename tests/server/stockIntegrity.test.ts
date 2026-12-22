/* eslint-disable @typescript-eslint/no-explicit-any */
/** v3.1 删除运单、最近删除、台账导出接上库存：卖过的不能删，没动过的件删了能原样回来。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import * as schema from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { addCost } from "../../server/services/costs.ts";
import { unlinkPackageFromOrder } from "../../server/services/orders/packageOps.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const { aiSummaries, brands, costEntries, listings, marketPrices, orderPackages, orders, packages, saleLines, sales, salesChannels, salesImportBatches, stockMoves, stockSettings, stockUnits } = schema;

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

let seq = 0;
async function make(name: string, quantity = 1, amount = "100") {
  seq += 1;
  const r = await call(db, "POST", "/api/orders", {
    platform: "Demo Shop", orderNo: `DEMO-STK-${String(seq).padStart(4, "0")}`, orderedAt: "2026-11-02T08:00:00.000Z", currency: "CNY", amount,
    items: [{ name, quantity }], package: { carrier: "Demo Express", trackingNo: `DEMO-STK-T${seq}` },
  });
  expect(r.status).toBe(201);
  const o = r.json.order as any;
  await ensureStock(db);
  return { id: o.id as string, pkg: o.packages[0].id as string, units: await unitsOf(o.id) };
}
const unitsOf = async (orderId: string) =>
  (await db.select({ u: stockUnits }).from(stockUnits).innerJoin(schema.orderItems, eq(stockUnits.orderItemId, schema.orderItems.id)).where(eq(schema.orderItems.orderId, orderId)).orderBy(stockUnits.seq)).map((r) => r.u);
const del = (items: any[]) => call(db, "POST", "/api/shipments/delete", { items });
const restoreAll = async () => call(db, "POST", "/api/trash/restore", { ids: (await call(db, "GET", "/api/trash")).json.items.map((i: any) => i.id) });

describe("解绑包裹", () => {
  it("包裹上记过费用就先不让解绑，删掉费用后可以", async () => {
    const o = await make("DEMO 解绑");
    const cost = await addCost(db, "package", o.pkg, { kind: "import_tax", amount: "12", currency: "CNY" });
    expect(cost.ok).toBe(true);
    const no = await unlinkPackageFromOrder(db, o.id, o.pkg);
    expect(no).toMatchObject({ ok: false });
    expect((no as { message: string }).message).toContain("税费或转运费");
    expect(await db.select().from(packages)).toHaveLength(1);
    await db.delete(costEntries);
    expect(await unlinkPackageFromOrder(db, o.id, o.pkg)).toMatchObject({ ok: true, packageDeleted: true });
  });
});

describe("删除运单和库存", () => {
  it("没动过的件跟着删，记录、件上的费用、品牌一起回来，编号不变，对账后也不多不少", async () => {
    const o = await make("DEMO 杯子", 2);
    const [brand] = await db.insert(brands).values({ name: "DEMO", nameKey: "demo" }).returning();
    await db.update(stockUnits).set({ brandId: brand!.id, brandSource: "manual", needsCheck: true }).where(eq(stockUnits.id, o.units[0]!.id));
    await db.insert(stockMoves).values({ stockUnitId: o.units[0]!.id, to: "transit", reason: "演示", actor: "test" });
    expect(await addCost(db, "unit", o.units[1]!.id, { kind: "other", amount: "5", currency: "CNY" })).toMatchObject({ ok: true });
    expect(await addCost(db, "package", o.pkg, { kind: "import_tax", amount: "8", currency: "CNY" })).toMatchObject({ ok: true });
    await ensureStock(db);
    const before = await unitsOf(o.id);
    const costs = await db.select().from(costEntries).orderBy(costEntries.id);

    expect((await del([{ orderId: o.id, packageId: o.pkg }])).status).toBe(200);
    for (const t of [stockUnits, stockMoves, costEntries]) expect(await db.select().from(t)).toEqual([]);

    expect((await restoreAll()).json.failed).toEqual([]);
    expect(await unitsOf(o.id)).toEqual(before);
    expect(await db.select().from(costEntries).orderBy(costEntries.id)).toEqual(costs);
    expect((await db.select().from(stockMoves)).map((m) => m.reason)).toContain("演示");
    await ensureStock(db);
    expect((await unitsOf(o.id)).map((u) => [u.id, u.costCny])).toEqual(before.map((u) => [u.id, u.costCny]));
  });

  it("恢复前品牌删了：件照样回来，品牌空着", async () => {
    const o = await make("DEMO 盘子");
    const [brand] = await db.insert(brands).values({ name: "DEMO", nameKey: "demo" }).returning();
    await db.update(stockUnits).set({ brandId: brand!.id }).where(eq(stockUnits.id, o.units[0]!.id));
    await del([{ orderId: o.id, packageId: o.pkg }]);
    await db.delete(brands);
    expect((await restoreAll()).json.failed).toEqual([]);
    expect(await unitsOf(o.id)).toMatchObject([{ id: o.units[0]!.id, brandId: null }]);
  });

  it("升级前删的运单（存的内容里没有件）：恢复后对账补上", async () => {
    const o = await make("DEMO 旧删除", 2);
    await del([{ orderId: o.id, packageId: o.pkg }]);
    const [row] = await db.select().from(schema.deletedShipments);
    const { stockUnits: _u, stockMoves: _m, ...old } = row!.payload!;
    await db.update(schema.deletedShipments).set({ payload: old });
    expect((await restoreAll()).json.failed).toEqual([]);
    await ensureStock(db);
    expect(await unitsOf(o.id)).toHaveLength(2);
  });

  it("有上架、出库、卖过的件：整批都不删，说明是哪几件、先做什么", async () => {
    const free = await make("DEMO 没动过");
    const used = await make("DEMO 用着的", 3);
    const [sale] = await db.insert(sales).values({ soldAt: new Date(), price: "150", status: "cancelled" }).returning();
    await db.insert(saleLines).values({ saleId: sale!.id, stockUnitId: used.units[2]!.id, active: false });
    await db.update(stockUnits).set({ saleState: "listed" }).where(eq(stockUnits.id, used.units[0]!.id));
    await db.update(stockUnits).set({ saleState: "written_off" }).where(eq(stockUnits.id, used.units[1]!.id));

    const r = await del([{ orderId: free.id, packageId: free.pkg }, { orderId: used.id, packageId: used.pkg }]);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ ok: false, code: "stock_in_use" });
    for (const text of ["第 1 件（已上架）", "第 2 件（已出库）", "第 3 件（有卖出记录）", "先下架", "撤销出库", "不能删"]) expect(r.json.message).toContain(text);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect((await call(db, "GET", "/api/trash")).json.items).toEqual([]);

    // 下架、撤销出库之后，卖过的那件仍然挡着
    await db.update(stockUnits).set({ saleState: "unlisted" });
    expect((await del([{ orderId: used.id, packageId: used.pkg }])).json.message).toMatch(/「DEMO 用着的」第 3 件（有卖出记录）还在/);
    expect((await del([{ orderId: free.id, packageId: free.pkg }])).status).toBe(200);
  });

  it("只删包裹、订单还在：卖过也照旧能删，件留着", async () => {
    const o = await make("DEMO 两个包裹");
    const [extra] = await db.insert(packages).values({ stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o.id, packageId: extra!.id });
    await db.update(stockUnits).set({ saleState: "sold" });
    expect((await del([{ orderId: o.id, packageId: extra!.id }])).status).toBe(200);
    expect(await unitsOf(o.id)).toHaveLength(1);
    // 同一批里先删包裹、再轮到最后一个包裹：订单会被删，要拦住，前面那个也不删
    const [again] = await db.insert(packages).values({ stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o.id, packageId: again!.id });
    expect((await del([{ orderId: o.id, packageId: again!.id }, { orderId: o.id, packageId: o.pkg }])).status).toBe(409);
    expect(await db.select().from(packages).where(eq(packages.id, again!.id))).toHaveLength(1);
  });
});

describe("台账导出带上进销存", () => {
  const STOCK = [stockSettings, brands, salesChannels, listings, stockUnits, stockMoves, salesImportBatches, sales, saleLines, marketPrices, aiSummaries] as PgTable[];

  it("导出成 JSON 再导进新库，每张表逐行一样", async () => {
    const o = await make("DEMO 导出", 2);
    await db.update(stockSettings).set({ realizeDays: 14, unsoldDays: 45 });
    const [brand] = await db.insert(brands).values({ name: "DEMO", nameKey: "demo", aliases: ["迪莫"] }).returning();
    const [channel] = await db.select().from(salesChannels).where(eq(salesChannels.name, "淘宝"));
    await db.update(salesChannels).set({ defaultFeeRate: "0.6", importMapping: { externalOrderNo: "订单编号" } }).where(eq(salesChannels.id, channel!.id));
    await db.delete(salesChannels).where(eq(salesChannels.name, "京东"));
    const [listing] = await db.insert(listings).values({ skuCode: "XX2612-001", title: "DEMO", titleKey: "demo", listPrice: "99", channelIds: [channel!.id] }).returning();
    await db.update(stockUnits).set({ brandId: brand!.id, listingId: listing!.id, saleState: "sold", soldAt: new Date() }).where(eq(stockUnits.id, o.units[0]!.id));
    await db.insert(stockMoves).values({ stockUnitId: o.units[0]!.id, from: "listed", to: "sold", reason: "卖出", actor: "test" });
    const [batch] = await db.insert(salesImportBatches).values({ channelId: channel!.id, actor: "test", rows: 1 }).returning();
    const [sale] = await db.insert(sales).values({ channelId: channel!.id, soldAt: new Date(), price: "150", externalOrderNo: "DEMO-EXT-1", importBatchId: batch!.id }).returning();
    await db.insert(saleLines).values({ saleId: sale!.id, stockUnitId: o.units[0]!.id });
    await db.insert(marketPrices).values({ title: "DEMO", titleKey: "demo", listingId: listing!.id, source: "xianyu", price: "120", currency: "CNY" });
    await db.insert(aiSummaries).values({ kind: "daily", period: "2026-12-22", content: "演示", facts: { n: 1 } });

    const dump = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, dump);
    for (const t of STOCK) {
      const sort = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
      const [a, b] = [await db.select().from(t), await mem.db.select().from(t)];
      expect(a.length, getTableConfig(t).name).toBeGreaterThan(0);
      expect(sort(b), getTableConfig(t).name).toEqual(sort(a));
    }
    await ensureStock(mem.db);
    expect(await mem.db.select().from(stockUnits)).toHaveLength(2);
    await mem.client.close();
  });

  it("旧备份没有进销存：照样能导入，自带的渠道还在，件由对账生成", async () => {
    await make("DEMO 旧备份", 2);
    const { stock: _s, ...old } = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, old);
    expect(await mem.db.select().from(salesChannels)).toHaveLength(3);
    await ensureStock(mem.db);
    expect(await mem.db.select().from(stockUnits)).toHaveLength(2);
    await mem.client.close();
  });
});
