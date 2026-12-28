/** 一单两件、两个包裹：删掉、解绑、恢复一个包裹，货不能算到另一个包裹里。数据是编造的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { looseParcel, looseShares, type ParcelsView } from "../../shared/domain/parcels.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItemAllocations, orderItems, orders, packages, sales, salesChannels, stockUnits } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { completePackage, confirmOrderFulfillment, createOrder, linkPackage, refreshOrderStatus, undoCompletePackage, unlinkPackageFromOrder } from "../../server/services/orders.ts";
import { readParcels, saveParcels } from "../../server/services/orders/parcels.ts";
import { listOrdersByIds } from "../../server/services/orders/queries.ts";
import { addCost } from "../../server/services/costs.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { todayForRole } from "../../server/services/stock/redact.ts";
import { boardToday } from "../../server/services/stock/view.ts";
import { deleteShipments, restoreTrash } from "../../server/services/trash.ts";
import { call } from "./googleFake.ts";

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

  it("上架、卖出、出库的件：从包裹里拿出来也不动；包裹里有它就不让删、不让解绑", async () => {
    const o = await two();
    await where(o);
    await db.update(stockUnits).set({ saleState: "sold", soldAt: new Date() }).where(eq(stockUnits.orderItemId, o.items.耳机));
    const c = await card(o);
    await save(o, c.view, { [o.p2]: [o.items.水壶] });
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit p2" });
    expect((await card(o)).in).toEqual({ p1: ["耳机"], p2: ["水壶"] });
    const why = "「耳机」第 1 件（已卖出）在这个包裹里。先在「包裹和商品」里把它挪到别的包裹，或点「取消卖出」（发过货的点「退货退回」）。";
    expect(await deleteShipments(db, [{ orderId: o.id, packageId: o.p1 }], { actor: "test" })).toEqual({ ok: false, code: "stock_in_use", message: `没有删除：${why}` });
    expect(await call(db, "DELETE", `/api/orders/${o.id}/packages/${o.p1}`)).toMatchObject({ status: 409, json: { ok: false, code: "stock_in_use", message: `没有解绑：${why}` } });
    expect(await where(o)).toEqual({ 耳机: "inhand p1 到过手", 水壶: "transit p2" });
    // 两个一起选上，是整单删：照整单的说法，只说一遍
    const both = await deleteShipments(db, [o.p1, o.p2].map((packageId) => ({ orderId: o.id, packageId })), { actor: "test" });
    expect(both).toMatchObject({ ok: false, message: "没有删除：「耳机」第 1 件（有卖出记录）还在库存里用着。有卖出记录的订单要留着算利润，不能删。" });
    // 没有动过的那个包裹照样能删；挪走以后，原来那个也能删
    const t = await drop(o, o.p2);
    await back(t);
    await save(o, (await card(o)).view, { [o.p2]: [o.items.耳机, o.items.水壶] });
    await drop(o, o.p1);
    expect((await db.select().from(stockUnits).where(eq(stockUnits.orderItemId, o.items.耳机)))[0]).toMatchObject({ saleState: "sold", packageId: o.p2, surplus: false });
  });

  it.each(["取消卖出", "退货退回", "下架"])("照提示做了「%s」：那个包裹就能删，件和盈亏都不变，恢复后和删之前一样", async (how) => {
    const o = await two();
    await where(o);
    const unit = async () => (await db.select().from(stockUnits).where(eq(stockUnits.orderItemId, o.items.耳机)))[0]!;
    const [channel] = await db.select().from(salesChannels);
    const { id } = await unit();
    const send = async (path: string, body: unknown) => {
      const r = await call(db, "POST", path, body);
      expect(r.status, r.text).toBeLessThan(300);
      return r.json;
    };
    const tries = () => deleteShipments(db, [{ orderId: o.id, packageId: o.p1 }], { actor: "test" });
    const gain = async () => (await db.select().from(sales).where(eq(sales.id, saleId)).then((r) => r[0] && [r[0].status, r[0].platformFee, r[0].shippingFee])) ?? null;
    let saleId = "00000000-0000-4000-8000-000000000000";
    if (how === "下架") await send("/api/stock/list", { channelIds: [channel!.id], unitIds: [id], price: "300" });
    else saleId = (await send("/api/sales", { channelId: channel!.id, unitIds: [id], price: "1500", ...(how === "退货退回" ? { shippedDay: "2026-12-20", shippingFee: "12" } : {}) })).sale.id;
    expect(await tries()).toMatchObject({ ok: false, code: "stock_in_use", message: expect.stringContaining(how) });
    if (how === "下架") await send("/api/stock/unlist", { unitIds: [id] });
    else await send(`/api/sales/${saleId}/${how === "取消卖出" ? "cancel" : "return"}`, {});
    const was = [await where(o), await gain(), (await unit()).id];
    const gone = await tries();
    expect(gone).toMatchObject({ ok: true });
    expect([await where(o), await gain(), (await unit()).id]).toEqual([{ 耳机: "inhand - 到过手", 水壶: "transit p2" }, was[1], id]);
    if (gone.ok) await back(gone.deleted[0]!.id);
    expect([await where(o), await gain(), (await unit()).id]).toEqual(was);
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

  describe("首页「没选包裹」", () => {
    const todo = async (o: Two) => {
      const board = await boardToday(db);
      return board.todos.find((t) => t.kind === "place")!.items.filter((i) => i.orderId === o.id);
    };
    it("两个包裹到了一个、货还没选：一单一条，点开的是到了的那个", async () => {
      const o = await two([]);
      const [hit, ...more] = await todo(o);
      expect(more).toEqual([]);
      expect(hit).toMatchObject({ packageId: o.p1, detail: "2 个包裹到了 1 个，这 2 件还没选在哪个里面" });
      expect(hit!.title).toMatch(/等 2 件$/);
      // 选好一件，还剩一件；都选好就没有了
      await replaceOrderAllocations(db, o.id, { allocations: [{ orderItemId: o.items.耳机, packageId: o.p1, quantity: 1 }] });
      expect(await todo(o)).toMatchObject([{ title: "水壶" }]);
      await replaceOrderAllocations(db, o.id, { allocations: [{ orderItemId: o.items.耳机, packageId: o.p1, quantity: 1 }, { orderItemId: o.items.水壶, packageId: o.p2, quantity: 1 }] });
      expect(await todo(o)).toEqual([]);
    });
    it("一个都没到的、只有一个包裹的、都到齐的，不提醒", async () => {
      const none = await two([]);
      await db.update(packages).set({ stage: "in_transit" }).where(eq(packages.id, none.p1));
      expect(await todo(none)).toEqual([]);
      const one = await two();
      await drop(one, one.p2);
      expect(await todo(one)).toEqual([]);
      expect(await todo(await two([], "delivered"))).toEqual([]);
    });
    it("帮手选不了，看不到", async () => {
      await two([]);
      const board = await boardToday(db);
      expect(board.todos.find((t) => t.kind === "place")!.total).toBeGreaterThan(0);
      expect(todayForRole(board, "helper").todos.map((t) => t.kind)).not.toContain("place");
    });
  });

  it("删除前先看一眼：只删一个包裹说费用，不算整单；两个都选才算整单", async () => {
    const o = await two();
    await addCost(db, "package", o.p2, { kind: "import_tax", amount: "60", currency: "CNY" });
    const see = async (...ids: string[]) => {
      const r = await call(db, "POST", "/api/shipments/delete/preview", { items: ids.map((packageId) => ({ orderId: o.id, packageId })) });
      return r.json.preview;
    };
    expect(await see(o.p2)).toEqual({ orders: 0, pieces: 0, fees: [{ kind: "import_tax", currency: "CNY", amount: "60.00" }] });
    expect(await see(o.p1)).toEqual({ orders: 0, pieces: 0, fees: [] });
    expect(await see(o.p1, o.p2)).toMatchObject({ orders: 1, fees: [] });
    expect((await call(db, "POST", "/api/shipments/delete/preview", { items: [] })).status).toBe(400);
  });

  it("改运单号：不能改成同一单另一个包裹在用的，空格、大小写不同也认得", async () => {
    const o = await two();
    const no = (await db.select().from(packages).where(eq(packages.id, o.p1)))[0]!.trackingNo!;
    const put = (trackingNo: string) => call(db, "POST", `/api/packages/${o.p2}/tracking`, { trackingNo });
    expect(await put(` ${no.toLowerCase().slice(0, 4)} ${no.toLowerCase().slice(4)}`)).toMatchObject({ status: 400, json: { message: expect.stringContaining("已经有一个包裹在用这个单号") } });
    expect((await put(`${no}X`)).status).toBe(200);
  });

  it("还在路上的有几个：取消的不算", async () => {
    const o = await two();
    expect((await card(o)).view.waiting).toBe(1);
    await db.update(packages).set({ stage: "cancelled" }).where(eq(packages.id, o.p2));
    expect((await card(o)).view.waiting).toBe(0);
  });

  it("清单上的「撤销」：人点过完成的才有，承运商签收的没有；撤销后也没有", async () => {
    const o = await two();
    const flags = async () => Object.fromEntries((await listOrdersByIds(db, [o.id], "board"))[0]!.packages.map((p) => [p.id === o.p1 ? "p1" : "p2", (p as { doneByHand?: boolean }).doneByHand ?? false]));
    expect(await flags()).toEqual({ p1: false, p2: false });
    await completePackage(db, o.p2, { actor: "test" });
    expect(await flags()).toEqual({ p1: false, p2: true });
    await undoCompletePackage(db, o.p2, { actor: "test" });
    expect(await flags()).toEqual({ p1: false, p2: false });
  });
});
