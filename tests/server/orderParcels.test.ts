/** v3.11.0 一单几个包裹：各记单号、装着哪几件、每件多少钱，一次存完。数据是编造的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import type { ParcelsIn, ParcelsView } from "../../shared/domain/parcels.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packages, stockUnits } from "../../server/db/schema.ts";
import { createOrder } from "../../server/services/orders.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { readParcels, saveParcels } from "../../server/services/orders/parcels.ts";
import { setPackageTracking } from "../../server/services/packageLegs.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { call } from "./googleFake.ts";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: query }));

describe("一单几个包裹", () => {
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

  /** 一个订单号、两样商品、一个包裹；价格不填的是 null */
  const order = async (items: { name: string; quantity?: number; unitPrice?: number }[] = [{ name: "DEMO 录音笔", unitPrice: 300 }, { name: "DEMO 麦克风", unitPrice: 100 }], amount: number | undefined = 400) => {
    n += 1;
    const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: `250-00000${n}-DEMO`, currency: "CNY", amount, items, package: { trackingNo: `DEMOA${n}`, carrier: "ECMS", stage: "delivered" }, actor: "test" });
    return { id: r.order!.id, first: r.order!.packages![0]!.id, no: `DEMOA${n}` };
  };
  const view = async (id: string): Promise<ParcelsView> => {
    const r = await readParcels(db, id);
    if (!r.ok) throw new Error(r.message);
    return r.view;
  };
  const save = async (id: string, input: ParcelsIn) => {
    const r = await saveParcels(db, id, input);
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  const why = async (id: string, input: unknown) => {
    const r = await saveParcels(db, id, input);
    return r.ok ? "存上了" : `${r.status} ${r.message}`;
  };
  const itemId = (v: ParcelsView, name: string) => v.items.find((i) => i.name === name)!.id;
  const one = (id: string, quantity = 1) => ({ itemId: id, quantity });
  const units = async (id: string) => {
    await ensureStock(db);
    const rows = await db.select({ name: orderItems.name, seq: stockUnits.seq, pkg: stockUnits.packageId, place: stockUnits.place, cost: stockUnits.itemCostCny }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, id));
    return rows.sort((a, b) => (a.name + a.seq < b.name + b.seq ? -1 : 1));
  };

  it("只有一个包裹：都在它里面；只改价格不写分配", async () => {
    const o = await order();
    const v = await view(o.id);
    expect(v).toMatchObject({ amount: "400.0000", currency: "CNY", parcels: [{ id: o.first, trackingNo: o.no, carrier: "ECMS", stage: "delivered", boxed: false }] });
    expect(v.parcels[0]!.items.map((s) => s.quantity)).toEqual([1, 1]);
    const r = await save(o.id, { expectedVersion: v.rowVersion, parcels: v.parcels.map((p) => ({ id: p.id, items: p.items })), prices: [{ itemId: itemId(v, "DEMO 录音笔"), unitPrice: "200" }] });
    expect(r.view.items.map((i) => Number(i.unitPrice)).sort()).toEqual([100, 200]);
    expect(await db.select().from(orderItemAllocations).where(eq(orderItemAllocations.packageId, o.first))).toHaveLength(0);
    // 成本 = 实付按标价比例摊：400 × 1/3、2/3
    expect((await units(o.id)).map((u) => Number(u.cost))).toEqual([266.67, 133.33]);
  });

  it("加第二个包裹、各装一件：各记各的单号，库存各跟各的包裹，新单号去查一次", async () => {
    const o = await order();
    const v = await view(o.id);
    const [pen, mic] = [itemId(v, "DEMO 录音笔"), itemId(v, "DEMO 麦克风")];
    const r = await call(db, "PUT", `/api/orders/${o.id}/parcels`, { expectedVersion: v.rowVersion, amount: "450", parcels: [{ id: o.first, items: [one(pen)] }, { trackingNo: "demo b 77", carrier: "UPS", items: [one(mic)] }] });
    expect(r.status).toBe(200);
    const saved = r.json.view as ParcelsView;
    const second = (r.json.added as string[])[0]!;
    expect(saved.amount).toBe("450.0000");
    expect(saved.rowVersion).toBeGreaterThan(v.rowVersion);
    expect(saved.parcels.map((p) => [p.id, p.trackingNo, p.items])).toEqual([[o.first, o.no, [one(pen)]], [second, "DEMOB77", [one(mic)]]]);
    expect((await units(o.id)).map((u) => [u.name, u.pkg, u.place])).toEqual([["DEMO 录音笔", o.first, "inhand"], ["DEMO 麦克风", second, "transit"]]);
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(query.mock.calls)).toContain("DEMOB77");
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.objectId, o.id)).then((all) => all.filter((l) => l.action === "order.parcels"));
    expect(log!.diff).toMatchObject({ assigned: true, added: [second] });
    // 第一个包裹到了、第二个还在路上：整单不算签收
    expect((await db.select({ s: orders.status }).from(orders).where(eq(orders.id, o.id)))[0]!.s).not.toBe("已签收");
  });

  it("第二个包裹还没单号：先放着，之后填上；同一个包裹，不会多出一个", async () => {
    const o = await order();
    const v = await view(o.id);
    const [pen, mic] = [itemId(v, "DEMO 录音笔"), itemId(v, "DEMO 麦克风")];
    const r = await save(o.id, { parcels: [{ id: o.first, items: [one(pen)] }, { trackingNo: "", items: [one(mic)] }] });
    expect(r.tracked).toEqual([]);
    const blank = r.view.parcels[1]!;
    expect(blank).toMatchObject({ trackingNo: null, stage: "pending_ship", items: [one(mic)] });
    await save(o.id, { parcels: [{ id: blank.id, carrier: "ヤマト運輸", items: [one(mic)] }] });
    expect((await view(o.id)).parcels[1]).toMatchObject({ trackingNo: null, carrier: "黑猫（Yamato）" });
    const done = await save(o.id, { parcels: [{ id: blank.id, trackingNo: "DEMOLATE9", items: [one(mic)] }] });
    expect(done.tracked).toEqual([blank.id]);
    expect(done.view.parcels).toHaveLength(2);
    expect(done.view.parcels[1]).toMatchObject({ id: blank.id, trackingNo: "DEMOLATE9", stage: "in_transit" });
  });

  it("一样 3 件分两个包裹（2 + 1），再挪一件过去", async () => {
    const o = await order([{ name: "DEMO 杯子", quantity: 3, unitPrice: 10 }], 30);
    const v = await view(o.id);
    const cup = v.items[0]!.id;
    const r = await save(o.id, { parcels: [{ id: o.first, items: [one(cup, 2)] }, { trackingNo: "DEMOCUP2", items: [one(cup, 1)] }] });
    const second = r.view.parcels[1]!.id;
    const at = async () => (await units(o.id)).map((u) => (u.pkg === second ? 2 : 1)).sort();
    expect(await at()).toEqual([1, 1, 2]);
    await save(o.id, { parcels: [{ id: o.first, items: [one(cup, 1)] }, { id: second, items: [one(cup, 2)] }] });
    expect(await at()).toEqual([1, 2, 2]);
    // 没列到的包裹原样留着
    expect(await why(o.id, { parcels: [{ id: second, items: [one(cup, 3)] }] })).toContain("一共 3 件，分到包裹里的有 4 件");
  });

  it("同名分开买的两行，挪到同一个包裹：还是 2 件", async () => {
    const o = await order([{ name: "DEMO 贴纸" }, { name: "DEMO 贴纸" }], 20);
    const [a, b] = (await db.select().from(orderItems).where(eq(orderItems.orderId, o.id))).map((r) => r.id).sort();
    const added = await save(o.id, { parcels: [{ trackingNo: `DEMOSTICK${n}`, items: [] }] });
    const second = added.added[0]!;
    // 以前在「商品分配」里分好的：各在一个包裹，算 2 件
    await db.insert(orderItemAllocations).values([{ orderItemId: a!, packageId: o.first, quantity: 1 }, { orderItemId: b!, packageId: second, quantity: 1 }]);
    const v = await view(o.id);
    expect(v.items).toHaveLength(2);
    await save(o.id, { parcels: [{ id: o.first, items: v.items.map((i) => one(i.id)) }, { id: second, items: [] }] });
    expect(await units(o.id)).toHaveLength(2);
    expect((await view(o.id)).items).toHaveLength(2);
  });

  it("登记时只写了一样、一件：补一样商品、改件数，和新包裹一起存", async () => {
    const o = await order([{ name: "DEMO 相机", unitPrice: 300 }], 300);
    const v = await view(o.id);
    const cam = v.items[0]!.id;
    const r = await save(o.id, { amount: "700", counts: [{ itemId: cam, quantity: 2 }], newItems: [{ key: "new-1", name: "DEMO 三脚架", quantity: 1, unitPrice: "100" }], parcels: [{ id: o.first, items: [one(cam, 2)] }, { trackingNo: `DEMOTRI${n}`, items: [{ itemId: "new-1", quantity: 1 }] }] });
    const second = r.added[0]!;
    expect(r.view.items.map((i) => [i.name, i.quantity]).sort()).toEqual([["DEMO 三脚架", 1], ["DEMO 相机", 2]]);
    expect((await units(o.id)).map((u) => [u.name, u.pkg, Number(u.cost)])).toEqual([["DEMO 三脚架", second, 100], ["DEMO 相机", o.first, 300], ["DEMO 相机", o.first, 300]]);
    // 上架了 1 件：可以减到 1，不能更少；同名的不能再加
    const [unit] = await db.select().from(stockUnits).where(eq(stockUnits.orderItemId, cam));
    await db.update(stockUnits).set({ saleState: "listed" }).where(eq(stockUnits.id, unit!.id));
    await save(o.id, { counts: [{ itemId: cam, quantity: 1 }], parcels: [{ id: o.first, items: [one(cam, 1)] }] });
    expect((await units(o.id)).filter((u) => u.name === "DEMO 相机")).toHaveLength(1);
    await save(o.id, { counts: [{ itemId: cam, quantity: 2 }], parcels: [{ id: o.first, items: [one(cam, 2)] }] });
    await ensureStock(db);
    await db.update(stockUnits).set({ saleState: "listed" }).where(eq(stockUnits.orderItemId, cam));
    expect(await why(o.id, { counts: [{ itemId: cam, quantity: 1 }], parcels: [{ id: o.first, items: [one(cam, 1)] }] })).toContain("件数不能少于 2");
    expect(await why(o.id, { newItems: [{ key: "new-1", name: "demo 相机", quantity: 1 }], parcels: [] })).toContain("已经有了");
  });

  it("件数以前多记了：改对以后，状态从「部分签收」变成「已签收」", async () => {
    const o = await order([{ name: "DEMO 台灯", quantity: 7, unitPrice: 100 }], 100);
    // 信建的单：人记的单，一个包裹到了就是都到了
    await db.update(auditLogs).set({ actor: "mail_job" }).where(and(eq(auditLogs.objectId, o.id), eq(auditLogs.action, "order.create")));
    const id = (await view(o.id)).items[0]!.id;
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, o.first));
    await refreshOrderStatus(db, o.id);
    const status = async () => (await db.select({ s: orders.status }).from(orders).where(eq(orders.id, o.id)))[0]!.s;
    expect(await status()).toBe("部分签收");
    await save(o.id, { counts: [{ itemId: id, quantity: 1 }], parcels: [{ id: o.first, items: [one(id, 1)] }] });
    expect(await status()).toBe("已签收");
  });

  it("不对的都不存，一点都不留", async () => {
    const o = await order();
    const v = await view(o.id);
    const [pen, mic] = v.items.map((i) => i.id);
    const count = async () => [(await db.select().from(orderPackages).where(eq(orderPackages.orderId, o.id))).length, (await db.select().from(packages)).length, (await view(o.id)).rowVersion];
    const before = await count();
    expect(await why(o.id, { expectedVersion: v.rowVersion - 1, parcels: [] })).toContain("409 这一单刚在别处改过");
    expect(await why(o.id, { parcels: [{ trackingNo: o.no, items: [] }] })).toContain("已经有一个包裹在用");
    expect(await why(o.id, { parcels: [{ id: o.first, trackingNo: "", items: [] }] })).toContain("不能清空");
    // 第一个新包裹没毛病，第二个不对：第一个也不留
    expect(await why(o.id, { parcels: [{ trackingNo: "DEMOOK1", items: [one(pen!)] }, { trackingNo: "DEMOOK2", items: [one(pen!)] }] })).toContain("一共 1 件");
    expect(await why(o.id, { parcels: [{ trackingNo: "DEMOOK3", items: [one(mic!)] }], amount: "很多" })).toContain("订单实付");
    expect(await why(o.id, { parcels: [], currency: "什么币" })).toContain("看不懂");
    expect(await count()).toEqual(before);
    expect(await why("00000000-0000-4000-8000-000000000000", { parcels: [] })).toBe("404 订单不存在");
    expect((await call(db, "PUT", "/api/orders/nope/parcels", { parcels: [] })).status).toBe(404);
    expect((await call(db, "GET", "/api/orders/nope/parcels")).status).toBe(404);
  });

  describe("编辑框开着的时候，后台查件补上了承运商", () => {
    /** 没写承运商的一单；再打开编辑框 */
    const bare = async () => {
      const o = await order();
      await db.update(packages).set({ carrier: null }).where(eq(packages.id, o.first));
      return o;
    };
    const track = async (id: string, carrier: string) => {
      query.mockResolvedValue({ ok: true, status: "in_transit", provider: "fake", carrier, events: [] });
      await refreshPackageTrack(db, id, { force: true });
    };
    const carriers = async (id: string) => (await view(id)).parcels.map((p) => p.carrier);
    /** 打开时的样子原样存回去，再加上人改的 */
    const from = (v: ParcelsView, change: Partial<ParcelsIn["parcels"][number]> = {}): ParcelsIn => ({ expectedVersion: v.rowVersion, expectedStamp: v.stamp!, amount: "410", parcels: v.parcels.map((p, i) => ({ id: p.id, items: p.items, ...(i ? {} : change) })) });
    beforeEach(() => db.update(packages).set({ stage: "in_transit" }));

    it("人没动过承运商：照样存上，补的也在；打开之前就补过的不影响", async () => {
      const o = await bare();
      const [second] = (await save(o.id, { parcels: [{ trackingNo: `DEMOB${n}`, items: [] }] })).added;
      await db.update(packages).set({ carrier: null }).where(eq(packages.id, second!));
      await track(o.first, "佐川急便");
      const opened = await view(o.id);
      expect(opened.parcels.map((p) => p.carrier)).toEqual(["佐川急便", null]);
      await track(second!, "顺丰速运");
      expect((await view(o.id)).stamp).not.toBe(opened.stamp);
      expect(await why(o.id, from(opened))).toBe("存上了");
      expect(await carriers(o.id)).toEqual(["佐川急便", "顺丰速运"]);
      expect((await view(o.id)).amount).toBe("410.0000");
    });

    it("两个包裹都是打开以后补的：也存得上；人写的承运商算人的", async () => {
      const o = await bare();
      const [second] = (await save(o.id, { parcels: [{ trackingNo: `DEMOB${n}`, items: [] }] })).added;
      await db.update(packages).set({ carrier: null }).where(eq(packages.id, second!));
      const opened = await view(o.id);
      await track(o.first, "佐川急便");
      await track(second!, "顺丰速运");
      expect(await why(o.id, from(opened, { carrier: "DHL" }))).toBe("存上了");
      expect(await carriers(o.id)).toEqual(["DHL", "顺丰速运"]);
    });

    it("人在别处写了承运商、补上以后又改过、同时还改了别的：照旧拦下", async () => {
      const o = await bare();
      const opened = await view(o.id);
      await setPackageTracking(db, o.first, { trackingNo: o.no, carrier: "佐川急便" });
      expect(await why(o.id, from(opened))).toContain("409 这一单刚在别处改过");

      const b = await bare();
      const was = await view(b.id);
      await track(b.first, "佐川急便");
      await setPackageTracking(db, b.first, { trackingNo: b.no, carrier: "DHL" });
      expect(await why(b.id, from(was))).toContain("409 这一单刚在别处改过");

      const c = await bare();
      const then = await view(c.id);
      await track(c.first, "佐川急便");
      await db.update(orderItems).set({ quantity: 3 }).where(eq(orderItems.id, then.items[0]!.id));
      expect(await why(c.id, from(then))).toContain("409 这一单刚在别处改过");
      expect((await view(c.id)).amount).toBe("400.0000");
    });

    it("人把单号改了、承运商没写：按新单号认，不沿用给旧单号补的", async () => {
      const o = await bare();
      const opened = await view(o.id);
      await track(o.first, "佐川急便");
      expect(await why(o.id, from(opened, { trackingNo: `DEMONEW${n}` }))).toBe("存上了");
      expect((await view(o.id)).parcels.map((p) => [p.trackingNo, p.carrier])).toEqual([[`DEMONEW${n}`, null]]);
    });
  });

  it("两个包裹的单号填反了，对调一下就行", async () => {
    const o = await order();
    const r = await save(o.id, { parcels: [{ trackingNo: `DEMOSWAP${n}`, items: [] }] });
    const second = r.added[0]!;
    await save(o.id, { parcels: [{ id: o.first, trackingNo: `DEMOSWAP${n}`, items: [] }, { id: second, trackingNo: o.no, items: [] }] });
    expect((await view(o.id)).parcels.map((p) => p.trackingNo)).toEqual([`DEMOSWAP${n}`, o.no]);
  });

  it("什么都没改：不记操作，版本不变", async () => {
    const o = await order();
    const v = await view(o.id);
    const r = await save(o.id, { amount: "400", currency: "CNY", parcels: v.parcels.map((p) => ({ id: p.id, trackingNo: p.trackingNo!, carrier: p.carrier!, items: p.items })), prices: v.items.map((i) => ({ itemId: i.id, unitPrice: i.unitPrice })) });
    expect(r.view.rowVersion).toBe(v.rowVersion);
    expect(r.tracked).toEqual([]);
  });
});
