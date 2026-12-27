/** 一单两件、两个包裹：删掉、解绑、恢复一个包裹，货不能算到另一个包裹里。数据是编造的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { looseParcel, looseShares, type ParcelsView } from "../../shared/domain/parcels.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItemAllocations, orderItems, orders, packages, stockUnits } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { confirmOrderFulfillment, createOrder, linkPackage, refreshOrderStatus, unlinkPackageFromOrder } from "../../server/services/orders.ts";
import { readParcels, saveParcels } from "../../server/services/orders/parcels.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { deleteShipments, restoreTrash } from "../../server/services/trash.ts";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: query }));

describe("没写进分配的货在哪（looseParcel）", () => {
  it("从没分过：只有一个包裹就在它里面，有几个就不知道", () => {
    expect(looseParcel({ split: false, live: ["a"] })).toBe("a");
    expect(looseParcel({ split: false, live: ["a", "b"] })).toBeNull();
    expect(looseParcel({ split: false, live: [] })).toBeNull();
  });
  it("分过：不跟着剩下的那个包裹走；不能挪的件留在原来那个", () => {
    expect(looseParcel({ split: true, live: ["a"] })).toBeNull();
    expect(looseParcel({ split: true, live: ["a", "b"], sat: "b" })).toBe("b");
    expect(looseParcel({ split: true, live: ["a"], sat: "b" })).toBeNull();
  });
});

describe("删掉一个包裹，里面的货", () => {
  let db: AppDb;
  let client: PGlite;
  let n = 0;
  beforeAll(async () => {
    ({ db, client } = await createMemoryDb());
    await applyMigrations(db);
  });
  afterAll(() => client.close());
  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ ok: true, status: "in_transit", provider: "fake", events: [] });
  });

  /** 耳机在已签收的 p1，水壶在路上的 p2。`put`：把哪几样写进分配 */
  async function two(put: ("耳机" | "水壶")[] = ["耳机", "水壶"], second = "in_transit") {
    n += 1;
    const r = await createOrder(db, {
      platform: "Amazon.co.jp", orderNo: `249-00000${n}-DEMO`, currency: "CNY", amount: 1200, actor: "test",
      items: [{ name: "耳机", quantity: 1, unitPrice: 1000 }, { name: "水壶", quantity: 1, unitPrice: 200 }],
      package: { trackingNo: `DEMOP${n}A`, carrier: "ECMS", stage: "delivered" },
    });
    const id = r.order!.id;
    const p1 = r.order!.packages![0]!.id;
    const p2 = (await linkPackage(db, id, { trackingNo: `DEMOP${n}B`, carrier: "ECMS", stage: second as "in_transit" }))!.id;
    const items = Object.fromEntries((await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => [i.name, i.id])) as Record<"耳机" | "水壶", string>;
    if (put.length) {
      const done = await replaceOrderAllocations(db, id, { allocations: put.map((name) => ({ orderItemId: items[name], packageId: name === "耳机" ? p1 : p2, quantity: 1 })) });
      expect(done.ok).toBe(true);
    }
    await refreshOrderStatus(db, id);
    return { id, p1, p2, items };
  }
  type Two = Awaited<ReturnType<typeof two>>;
  const where = async (o: Two) => {
    await ensureStock(db);
    const rows = await db.select({ name: orderItems.name, pkg: stockUnits.packageId, place: stockUnits.place, got: stockUnits.receivedAt }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, o.id));
    return Object.fromEntries(rows.map((r) => [r.name, `${r.place} ${r.pkg === o.p1 ? "p1" : r.pkg === o.p2 ? "p2" : "-"}${r.got ? " 到过手" : ""}`]));
  };
  const card = async (o: Two) => {
    const r = await readParcels(db, o.id);
    if (!r.ok) throw new Error(r.message);
    const name = (id: string) => r.view.items.find((i) => i.id === id)!.name;
    return { view: r.view, in: Object.fromEntries(r.view.parcels.map((p) => [p.id === o.p1 ? "p1" : p.id === o.p2 ? "p2" : "新", p.items.map((s) => name(s.itemId)).sort()])), loose: looseShares(r.view.items, r.view.parcels).map((s) => name(s.itemId)) };
  };
  const drop = async (o: Two, packageId: string) => {
    const r = await deleteShipments(db, [{ orderId: o.id, packageId }], { actor: "test" });
    if (!r.ok) throw new Error(r.message);
    return r.deleted[0]!.id;
  };
  const back = async (id: string) => {
    const r = await restoreTrash(db, [id], { actor: "test" });
    expect(r.failed).toEqual([]);
  };
  const raws = async (o: Two) => (await db.select().from(orderItems).where(eq(orderItems.orderId, o.id))).map((i) => i.raw);
  const status = async (o: Two) => (await db.select().from(orders).where(eq(orders.id, o.id)))[0]!.status;
  const save = async (o: Two, view: ParcelsView, put: Record<string, string[]>) => {
    const r = await saveParcels(db, o.id, { expectedVersion: view.rowVersion, parcels: view.parcels.map((p) => ({ id: p.id, items: (put[p.id] ?? []).map((itemId) => ({ itemId, quantity: 1 })) })) });
    if (!r.ok) throw new Error(r.message);
  };

  it("在路上的那个删掉：货不知道在哪、算在途，不变成在手；卡片也这么写；恢复后和原来一样", async () => {
    const o = await two();
    const was = { at: await where(o), card: await card(o), raws: await raws(o) };
    expect(was.at).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit p2" });
    const t = await drop(o, o.p2);
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit -" });
    expect(await card(o)).toMatchObject({ in: { p1: ["耳机"] }, loose: ["水壶"] });
    // 再对一遍账，不变
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit -" });
    await back(t);
    expect(await where(o)).toEqual(was.at);
    expect((await card(o)).in).toEqual(was.card.in);
    expect(await raws(o)).toEqual(was.raws);
  });

  it("到手的那个删掉：货还在手上，不跟着另一个变回在途；恢复后坐回去", async () => {
    const o = await two();
    const was = await where(o);
    const t = await drop(o, o.p1);
    expect(await where(o)).toEqual({ 耳机: "inhand - 到过手", 水壶: "transit p2" });
    expect(await where(o)).toEqual({ 耳机: "inhand - 到过手", 水壶: "transit p2" });
    await back(t);
    expect(await where(o)).toEqual(was);
  });

  it("解绑接口也一样", async () => {
    const o = await two();
    await where(o);
    expect((await unlinkPackageFromOrder(db, o.id, o.p2)).ok).toBe(true);
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit -" });
  });

  it("最后一条分配跟着删没了：记得分过，剩下的包裹到了也不算到齐；恢复后记号没了", async () => {
    const o = await two(["水壶"]);
    const was = { at: await where(o), raws: await raws(o), status: await status(o) };
    expect(was.at).toEqual({ 耳机: "transit -", 水壶: "transit p2" });
    const t = await drop(o, o.p2);
    expect(await db.select().from(orderItemAllocations).where(eq(orderItemAllocations.packageId, o.p1))).toHaveLength(0);
    await refreshOrderStatus(db, o.id);
    expect(await status(o)).toBe("部分签收");
    expect(await where(o)).toEqual({ 耳机: "transit -", 水壶: "transit -" });
    expect((await card(o)).loose.sort()).toEqual(["水壶", "耳机"].sort());
    await back(t);
    expect(await where(o)).toEqual(was.at);
    expect(await raws(o)).toEqual(was.raws);
    expect(await status(o)).toBe(was.status);
  });

  it("最后一条没了以后，人确认过到齐：都算在手", async () => {
    const o = await two(["水壶"]);
    await drop(o, o.p2);
    expect((await confirmOrderFulfillment(db, o.id)).ok).toBe(true);
    expect(await status(o)).toBe("已签收");
    expect(await where(o)).toMatchObject({ 耳机: expect.stringContaining("inhand"), 水壶: expect.stringContaining("inhand") });
  });

  it("整单从没分过：照旧都算在剩下的那个包裹里，恢复后回到不知道", async () => {
    const o = await two([]);
    expect(await where(o)).toEqual({ 耳机: "transit -", 水壶: "transit -" });
    const t = await drop(o, o.p2);
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "inhand p1 到过手" });
    expect(await card(o)).toMatchObject({ in: { p1: ["水壶", "耳机"].sort() }, loose: [] });
    await back(t);
    expect(await where(o)).toEqual({ 耳机: "transit -", 水壶: "transit -" });
  });

  it("只剩一个包裹、货没分到：在卡片上能选进去，也能再拿出来", async () => {
    const o = await two();
    await where(o);
    await drop(o, o.p2);
    let c = await card(o);
    await save(o, c.view, { [o.p1]: [o.items.耳机, o.items.水壶] });
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "inhand p1 到过手" });
    // 拿出来：到过手的也不再算在手
    c = await card(o);
    await save(o, c.view, { [o.p1]: [o.items.耳机] });
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit -" });
    // 全拿出来：还是分过的单
    c = await card(o);
    await save(o, c.view, {});
    expect(await where(o)).toEqual({ 耳机: "transit -", 水壶: "transit -" });
    expect((await card(o)).in).toEqual({ p1: [] });
  });

  it("上架、卖出、验过货的件：删掉包裹、从包裹里拿出来，都不动它们的状态", async () => {
    const o = await two();
    await where(o);
    await db.update(stockUnits).set({ saleState: "sold", soldAt: new Date() }).where(eq(stockUnits.orderItemId, o.items.耳机));
    const c = await card(o);
    await save(o, c.view, { [o.p2]: [o.items.水壶] });
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit p2" });
    expect((await card(o)).in).toEqual({ p1: ["耳机"], p2: ["水壶"] });
    await drop(o, o.p1);
    expect(await where(o)).toEqual({ 耳机: "inhand - 到过手", 水壶: "transit p2" });
    const [u] = await db.select().from(stockUnits).where(eq(stockUnits.orderItemId, o.items.耳机));
    expect(u).toMatchObject({ saleState: "sold", surplus: false });
  });

  it("升级前就到手、没写进分配的件：不变回在途，卡片和库存写的一样", async () => {
    const o = await two(["耳机"]);
    // 旧版：只剩一个包裹时，没分的也算在它里面
    await where(o);
    await db.update(stockUnits).set({ packageId: o.p1, place: "inhand", receivedAt: new Date("2026-12-01T00:00:00Z") }).where(eq(stockUnits.orderItemId, o.items.水壶));
    await db.delete(packages).where(eq(packages.id, o.p2));
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "inhand p1 到过手" });
    expect(await card(o)).toMatchObject({ in: { p1: ["水壶", "耳机"].sort() }, loose: [] });
  });

  it("另一个包裹取消了：里面的货也不算进到手的那个", async () => {
    const o = await two();
    await db.update(packages).set({ stage: "cancelled" }).where(and(eq(packages.id, o.p2)));
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit -" });
  });
});
