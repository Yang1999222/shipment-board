/**
 * v3.11.0 「包裹和商品」碰上别的事：合箱、取消、签收、卖出、同名几行、合单、合并、删了恢复、两个人同时改。
 * 看存完以后库存件数、到手、成本、利润对不对。单号、商品、金额全是编的。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { overShares, type ParcelsIn, type ParcelsView } from "../../shared/domain/parcels.ts";
import type { SaleView } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, deletedShipments, orderItemAllocations, orderItems, orderPackages, orders, packageForwarding, packageLegs, packages, salesChannels, stockMoves, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { createBox, undoBox, updateBox } from "../../server/services/consolidations.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { saveParcels } from "../../server/services/orders/parcels.ts";
import { COST_MOVE, ensureStock } from "../../server/services/stock/reconcile.ts";
import { deleteShipments, restoreTrash } from "../../server/services/trash.ts";
import { trySave } from "../../src/lib/parcelsApi.ts";
import { bodyOf, formOf, setCount, setPrice, setQuantity, shown } from "../../src/lib/parcelsForm.ts";
import { call } from "./googleFake.ts";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: query }));

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec("truncate orders, packages, cost_entries, deleted_shipments, audit_logs, consolidations, sales cascade");
  query.mockReset();
  query.mockResolvedValue({ ok: true, status: "in_transit", provider: "fake", events: [] });
});

const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
type Line = { name: string; quantity?: number; unitPrice?: string; cancelled?: boolean };
/** 一单：几行商品，几个包裹（阶段）；at 是第几行分到第几个包裹几件 */
async function order(lines: Line[], stages: string[], opts: { amount?: string | null; currency?: string | null; at?: [line: number, box: number, quantity: number][]; createdAt?: Date } = {}) {
  n += 1;
  const orderNo = `250-${String(9_440_000 + n)}-1000001`;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: opts.currency === undefined ? "CNY" : opts.currency, amount: opts.amount === undefined ? "400" : opts.amount, createdAt: opts.createdAt ?? new Date("2026-12-01T00:00:00Z") }).returning();
  const items = [];
  for (const l of lines) items.push((await db.insert(orderItems).values({ orderId: o!.id, name: l.name, quantity: l.quantity ?? 1, unitPrice: l.unitPrice ?? null, cancelled: l.cancelled ?? false }).returning())[0]!.id);
  const boxes: string[] = [];
  for (const [i, stage] of stages.entries()) {
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: `JDDEMO${n}X${i + 1}`, stage }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id, createdAt: new Date(Date.UTC(2026, 11, 2, 0, i)) });
    boxes.push(p!.id);
  }
  if (opts.at?.length) await db.insert(orderItemAllocations).values(opts.at.map(([l, b, quantity]) => ({ orderItemId: items[l]!, packageId: boxes[b]!, quantity })));
  await refreshOrderStatus(db, o!.id);
  return { id: o!.id, items, boxes, no: (i: number) => `JDDEMO${n}X${i + 1}` };
}
const view = async (id: string) => (await ok("GET", `/api/orders/${id}/parcels`)).view as ParcelsView;
const save = async (id: string, input: ParcelsIn) => (await ok("PUT", `/api/orders/${id}/parcels`, input)).view as ParcelsView;
const why = async (id: string, input: unknown) => {
  const r = await call(db, "PUT", `/api/orders/${id}/parcels`, input as object);
  return r.status === 200 ? "存上了" : `${r.status} ${(r.json as { message?: string })?.message}`;
};
/** 原样的一份，改哪样再改 */
const asIs = (v: ParcelsView): ParcelsIn => ({ expectedVersion: v.rowVersion, parcels: v.parcels.map((p) => ({ id: p.id, items: p.items })) });
const put = (itemId: string, quantity = 1) => ({ itemId, quantity });
const units = async (id: string) => {
  await ensureStock(db);
  const rows = await db.select({ u: stockUnits, name: orderItems.name }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, id)).orderBy(asc(orderItems.name), asc(stockUnits.seq));
  return rows.map((r) => ({ name: r.name, ...r.u }));
};
const short = async (id: string, boxes: string[]) => (await units(id)).map((u) => `${u.name} 包裹${boxes.indexOf(u.packageId ?? "") + 1} ${u.place} ${u.itemCostCny == null ? "没成本" : Number(u.itemCostCny)}${u.surplus ? " 多出来的" : ""}`);
const sell = async (unitId: string, price = "300") => {
  const channelId = (await db.select().from(salesChannels)).find((c) => c.name === "闲鱼")!.id;
  return ((await ok("POST", "/api/sales", { channelId, unitIds: [unitId], price, platformFee: "0" })) as { sale: SaleView }).sale;
};
const sale = async (id: string) => ((await ok("GET", "/api/sales?size=100")) as { sales: SaleView[] }).sales.find((s) => s.id === id)!;

describe("合箱里的包裹", () => {
  it("单号不能改，商品、价格能改；拆箱以后又能改单号", async () => {
    const o = await order([{ name: "DEMO A", unitPrice: "300" }, { name: "DEMO B", unitPrice: "100" }], ["at_warehouse", "at_warehouse"], { at: [[0, 0, 1], [1, 1, 1]] });
    await db.insert(packageForwarding).values(o.boxes.map((packageId) => ({ packageId, forwarder: "jchere", warehouse: "大阪仓" })));
    const box = await createBox(db, { packageIds: o.boxes, trackingNo: "DEMOBOX9001", carrier: "佐川急便" });
    if (!box.ok) throw new Error(box.message);
    const v = await view(o.id);
    expect(v.parcels.map((p) => [p.trackingNo, p.boxed])).toEqual([["DEMOBOX9001", true], ["DEMOBOX9001", true]]);
    expect(await why(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0], trackingNo: "DEMOOTHER1", items: v.parcels[0]!.items }] })).toContain("在合箱里");
    expect(await why(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0], carrier: "UPS", items: v.parcels[0]!.items }] })).toContain("在合箱里");
    const moved = await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [] }, { id: o.boxes[1]!, items: [put(o.items[0]!), put(o.items[1]!)] }], prices: [{ itemId: o.items[0]!, unitPrice: "100" }] });
    expect(moved.parcels.map((p) => p.items.length)).toEqual([0, 2]);
    expect(await short(o.id, o.boxes)).toEqual(["DEMO A 包裹2 transit 200", "DEMO B 包裹2 transit 200"]);
    // 单号照原样一起发过来的，不算改
    const same = await view(o.id);
    expect(await why(o.id, { ...asIs(same), parcels: same.parcels.map((p) => ({ id: p.id, trackingNo: p.trackingNo!, carrier: p.carrier!, items: p.items })) })).toBe("存上了");
    const undone = await undoBox(db, box.id);
    expect(undone.ok).toBe(true);
    const back = await view(o.id);
    expect(back.parcels.map((p) => [p.trackingNo, p.boxed])).toEqual([[o.no(0), false], [o.no(1), false]]);
    const done = await save(o.id, { ...asIs(back), parcels: [{ id: o.boxes[0]!, trackingNo: "DEMOFIXED1", items: [] }, { id: o.boxes[1]!, items: back.parcels[1]!.items }] });
    expect(done.parcels.map((p) => p.trackingNo)).toEqual(["DEMOFIXED1", o.no(1)]);
  });

  it("箱子还没填单号：包裹自己的单号能改，再填箱子单号照样挂上", async () => {
    const o = await order([{ name: "DEMO A" }], ["at_warehouse", "at_warehouse"]);
    await db.insert(packageForwarding).values(o.boxes.map((packageId) => ({ packageId, forwarder: "jchere", warehouse: "大阪仓" })));
    const box = await createBox(db, { packageIds: o.boxes });
    if (!box.ok) throw new Error(box.message);
    const v = await view(o.id);
    expect(v.parcels[0]!.boxed).toBe(false);
    await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, trackingNo: "DEMOIN77", items: v.parcels[0]!.items }] });
    expect((await updateBox(db, box.id, { trackingNo: "DEMOBOX77", carrier: "佐川急便" })).ok).toBe(true);
    expect((await view(o.id)).parcels[0]).toMatchObject({ trackingNo: "DEMOBOX77", boxed: true });
    const legs = await db.select().from(packageLegs).where(eq(packageLegs.packageId, o.boxes[0]!)).orderBy(asc(packageLegs.seq));
    expect(legs.map((l) => l.trackingNo)).toEqual(["DEMOIN77", "DEMOBOX77"]);
  });
});

describe("取消、签收、卖出", () => {
  it("取消了一样：不能再分，分着的留着；价格只按剩下的算", async () => {
    const o = await order([{ name: "DEMO A", unitPrice: "300" }, { name: "DEMO B", unitPrice: "100" }, { name: "DEMO 取消的", unitPrice: "50", cancelled: true }], ["delivered", "in_transit"], { at: [[0, 0, 1], [1, 1, 1], [2, 1, 1]] });
    const v = await view(o.id);
    expect(await why(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0], items: [put(o.items[0]!), put(o.items[2]!)] }, { id: o.boxes[1], items: [put(o.items[1]!)] }] })).toContain("已经取消了");
    await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!), put(o.items[1]!)] }, { id: o.boxes[1]!, items: [put(o.items[2]!)] }] });
    expect(await short(o.id, o.boxes)).toEqual(["DEMO A 包裹1 inhand 300", "DEMO B 包裹1 inhand 100"]);
  });

  it("整单取消了：还能打开、改价格，不会多出库存，也不会变回没取消", async () => {
    const o = await order([{ name: "DEMO A", unitPrice: "300" }], ["in_transit"]);
    await ok("POST", `/api/orders/${o.id}/cancel`, {});
    const v = await view(o.id);
    expect(v.items[0]).toMatchObject({ cancelled: true });
    await save(o.id, { ...asIs(v), amount: "10" });
    expect(await units(o.id)).toEqual([]);
    expect((await db.select().from(orders).where(eq(orders.id, o.id)))[0]).toMatchObject({ status: "已取消", amount: "10.0000" });
  });

  it("包裹取消了：只改价格不动分配；东西挪到取消了的包裹里，不存", async () => {
    const o = await order([{ name: "DEMO A", unitPrice: "300" }, { name: "DEMO B", unitPrice: "100" }], ["in_transit", "cancelled"]);
    const v = await view(o.id);
    expect(v.parcels.map((p) => p.items.length)).toEqual([2, 0]);
    await save(o.id, { ...asIs(v), prices: [{ itemId: o.items[1]!, unitPrice: "300" }] });
    expect(await db.select().from(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, o.items))).toEqual([]);
    expect(await short(o.id, o.boxes)).toEqual(["DEMO A 包裹1 transit 200", "DEMO B 包裹1 transit 200"]);
    const now = await view(o.id);
    expect(await why(o.id, { ...asIs(now), parcels: [{ id: o.boxes[0], items: [put(o.items[0]!)] }, { id: o.boxes[1], items: [put(o.items[1]!)] }] })).toContain("已经取消");
  });

  it("已上架、已卖出的件：挪包裹、改价格后还是那几件；卖掉那件的成本和利润跟着变，留一条记录", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2, unitPrice: "100" }, { name: "DEMO B", unitPrice: "200" }], ["delivered", "in_transit"], { at: [[0, 0, 2], [1, 1, 1]] });
    const before = await units(o.id);
    const [one, two] = before.filter((u) => u.name === "DEMO A");
    await db.update(stockUnits).set({ saleState: "listed" }).where(eq(stockUnits.id, two!.id));
    const sold = await sell(one!.id);
    expect(sold).toMatchObject({ costTotal: "100.00", profit: "200.00" });
    const v = await view(o.id);
    // 一件 A 挪去第 2 个包裹，A 改成 300 一件
    await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!)] }, { id: o.boxes[1]!, items: [put(o.items[0]!), put(o.items[1]!)] }], prices: [{ itemId: o.items[0]!, unitPrice: "300" }] });
    const after = await units(o.id);
    expect(after.map((u) => u.id).sort()).toEqual(before.map((u) => u.id).sort());
    expect(after.some((u) => u.surplus)).toBe(false);
    expect(after.filter((u) => u.name === "DEMO A").map((u) => [u.packageId === o.boxes[0] ? 1 : 2, Number(u.itemCostCny)]).sort()).toEqual([[1, 150], [2, 150]]);
    expect(after.find((u) => u.name === "DEMO B")).toMatchObject({ itemCostCny: "100.00" });
    expect(await sale(sold.id)).toMatchObject({ costTotal: "150.00", profit: "150.00" });
    expect(await db.select().from(stockMoves).where(and(eq(stockMoves.stockUnitId, one!.id), eq(stockMoves.reason, COST_MOVE)))).toHaveLength(1);
  });

  it("签收了的件挪错包裹再挪回来：到手日期还是原来那天", async () => {
    const o = await order([{ name: "DEMO A" }, { name: "DEMO B" }], ["delivered", "in_transit"], { at: [[0, 0, 1], [1, 1, 1]] });
    await units(o.id);
    const day = new Date("2026-12-05T03:00:00Z");
    await db.update(stockUnits).set({ receivedAt: day }).where(eq(stockUnits.orderItemId, o.items[0]!));
    const v = await view(o.id);
    await save(o.id, { ...asIs(v), prices: [{ itemId: o.items[0]!, unitPrice: "9" }, { itemId: o.items[1]!, unitPrice: "9" }] });
    expect((await units(o.id))[0]!.receivedAt).toEqual(day);
  });
});

describe("同名的几行", () => {
  it("信里重复读出来的两行：显示一样，改价改在有价的那行，挪包裹还是 1 件", async () => {
    const o = await order([{ name: "DEMO 杯子" }, { name: "DEMO 杯子", unitPrice: "80" }], ["delivered", "in_transit"]);
    const v = await view(o.id);
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).toMatchObject({ quantity: 1, unitPrice: "80.0000" });
    const id = v.items[0]!.id;
    const r = await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [] }, { id: o.boxes[1]!, items: [put(id)] }], prices: [{ itemId: id, unitPrice: "90" }] });
    expect(r.items).toEqual([expect.objectContaining({ id, unitPrice: "90.0000", quantity: 1 })]);
    expect((await db.select().from(orderItems).where(eq(orderItems.orderId, o.id))).map((i) => i.unitPrice).sort()).toEqual(["90.0000", null]);
    expect(await short(o.id, o.boxes)).toEqual(["DEMO 杯子 包裹2 transit 400"]);
  });

  it("分开买的两行各有价：各是各的，改一行不动另一行，都挪到一个包裹还是 2 件", async () => {
    const o = await order([{ name: "DEMO 杯子", unitPrice: "80" }, { name: "DEMO 杯子", unitPrice: "120" }], ["delivered", "in_transit"], { at: [[0, 0, 1], [1, 1, 1]] });
    const v = await view(o.id);
    expect(v.items).toHaveLength(2);
    const r = await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [] }, { id: o.boxes[1]!, items: v.items.map((i) => put(i.id)) }], prices: [{ itemId: o.items[0]!, unitPrice: "280" }] });
    expect(r.items.map((i) => [i.id === o.items[0], Number(i.unitPrice)]).sort()).toEqual([[false, 120], [true, 280]]);
    expect((await short(o.id, o.boxes)).sort()).toEqual(["DEMO 杯子 包裹2 transit 120", "DEMO 杯子 包裹2 transit 280"]);
  });
});

describe("一个包裹挂在两张订单上（合单发货）", () => {
  it("在这一单改单号：是同一个包裹，另一单也是新单号；里面的商品只列这一单的", async () => {
    const a = await order([{ name: "DEMO A" }], ["in_transit"]);
    const b = await order([{ name: "DEMO B" }], []);
    await db.insert(orderPackages).values({ orderId: b.id, packageId: a.boxes[0]! });
    await refreshOrderStatus(db, b.id);
    const other = await view(b.id);
    const v = await view(a.id);
    expect(v.items.map((i) => i.name)).toEqual(["DEMO A"]);
    await save(a.id, { ...asIs(v), parcels: [{ id: a.boxes[0]!, trackingNo: "DEMOSHARED2", items: v.parcels[0]!.items }] });
    const now = await view(b.id);
    expect(now.parcels).toEqual([{ ...other.parcels[0], trackingNo: "DEMOSHARED2", carrier: now.parcels[0]!.carrier, items: [put(b.items[0]!)] }]);
    expect(await db.select().from(packages)).toHaveLength(1);
    // 另一单给它的东西挪到新包裹，这一单的不动
    await save(b.id, { ...asIs(now), parcels: [{ id: a.boxes[0]!, items: [] }, { trackingNo: "DEMOSOLO1", items: [put(b.items[0]!)] }] });
    expect(await short(a.id, a.boxes)).toEqual(["DEMO A 包裹1 transit 400"]);
    expect((await view(a.id)).parcels).toHaveLength(1);
  });
});

describe("合并、恢复合并、删包裹再恢复", () => {
  const merge = (keepId: string, dropId: string) => ok("POST", "/api/orders/merge", { keepId, dropIds: [dropId], itemsFrom: keepId });
  const restore = async () => {
    const ids = (await db.select().from(deletedShipments)).map((t) => t.id);
    const r = await ok("POST", "/api/trash/restore", { ids });
    if (r.failed.length) throw new Error(JSON.stringify(r.failed));
  };
  const same = async (a: string, b: string) => {
    const nos = await db.select().from(orders).where(inArray(orders.id, [a, b]));
    const no = nos.find((o) => o.id === a)!.orderNo;
    await db.update(orders).set({ orderNo: `订单号 ${no}`, mergeKey: null }).where(eq(orders.id, b));
  };

  it("合着时在卡片里重新分过，再拆开：照人分的，不会分得比买的多", async () => {
    const a = await order([{ name: "DEMO A", quantity: 2 }], ["in_transit", "in_transit"], { at: [[0, 0, 1], [0, 1, 1]] });
    const b = await order([{ name: "DEMO A", quantity: 2 }], ["in_transit"]);
    await same(a.id, b.id);
    await merge(a.id, b.id);
    const v = await view(a.id);
    expect(v.parcels).toHaveLength(3);
    const cup = v.items[0]!.id;
    await save(a.id, { ...asIs(v), parcels: v.parcels.map((p) => ({ id: p.id, items: p.id === a.boxes[0] ? [put(cup, 2)] : [] })) });
    await restore();
    const back = await view(a.id);
    expect(back.parcels.map((p) => p.id).sort()).toEqual([...a.boxes].sort());
    const packed = back.parcels.flatMap((p) => p.items).reduce((s, i) => s + i.quantity, 0);
    expect(packed).toBe(2);
    expect(back.parcels.find((p) => p.id === a.boxes[0])!.items).toEqual([put(cup, 2)]);
  });

  it("删了一个包裹，剩下的重新分过，再恢复：件数不超，还能打开、能存", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2 }], ["in_transit", "in_transit"], { at: [[0, 0, 1], [0, 1, 1]] });
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.boxes[1] }] });
    const v = await view(o.id);
    await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 2)] }] });
    await restore();
    const back = await view(o.id);
    expect(back.parcels).toHaveLength(2);
    expect(back.parcels.flatMap((p) => p.items).reduce((s, i) => s + i.quantity, 0)).toBeLessThanOrEqual(2);
    expect(await why(o.id, asIs(back))).toBe("存上了");
    expect(await units(o.id)).toHaveLength(2);
  });
});

describe("同时改、半路出错", () => {
  it("两个人拿着同一版一起存：只有一个成，不会多出包裹", async () => {
    const o = await order([{ name: "DEMO A" }], ["in_transit"]);
    const v = await view(o.id);
    const add = { ...asIs(v), parcels: [...asIs(v).parcels, { trackingNo: "", items: [] }] };
    const r = await Promise.all([1, 2].map(() => call(db, "PUT", `/api/orders/${o.id}/parcels`, add)));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await view(o.id)).parcels).toHaveLength(2);
  });

  it("存到一半出错：一点都不留", async () => {
    const o = await order([{ name: "DEMO A", unitPrice: "300" }], ["in_transit"]);
    const v = await view(o.id);
    await client.exec("create function demo_fail() returns trigger language plpgsql as $$ begin raise exception 'DEMO 断了'; end $$; create trigger demo_fail before insert on order_item_allocations for each row execute function demo_fail()");
    try {
      const r = await call(db, "PUT", `/api/orders/${o.id}/parcels`, { ...asIs(v), amount: "1", parcels: [{ id: o.boxes[0]!, trackingNo: "DEMOHALF1", items: [] }, { trackingNo: "DEMOHALF2", items: [put(o.items[0]!)] }] }).catch((e: unknown) => ({ status: 500, text: String(e), json: null }));
      expect(r.status).toBe(500);
    } finally {
      await client.exec("drop trigger demo_fail on order_item_allocations; drop function demo_fail()");
    }
    expect(await view(o.id)).toEqual(v);
    expect(await db.select().from(packages)).toHaveLength(1);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([[{ parcels: [null] }], [{ parcels: ["x"] }], [{ parcels: [{ items: 5 }] }], [{ parcels: [{ items: "ab" }] }], [{ parcels: [{ items: [null] }] }], [{ parcels: [], prices: {} }], [{ parcels: [], prices: [null] }], [{ parcels: 3 }], [[]], [{ parcels: [{ trackingNo: {}, items: [] }] }], [{ parcels: [{ carrier: {}, items: [] }] }]])("乱写的 %j：说不对，不是服务端出错", async (body) => {
    const o = await order([{ name: "DEMO A" }], ["in_transit"]);
    expect(await why(o.id, body)).toMatch(/^400 .+/);
  });
});

describe("币种", () => {
  const typed = async (currency: string | null, input: Partial<ParcelsIn>) => {
    const o = await order([{ name: "DEMO A", unitPrice: "10" }], ["in_transit"], { currency, amount: "10" });
    const v = await view(o.id);
    const said = await why(o.id, { ...asIs(v), ...input, prices: input.prices?.map((p) => ({ ...p, itemId: o.items[0] })) });
    const now = await view(o.id);
    return [said, now.currency, Number(now.amount), Number(now.items[0]!.unitPrice)];
  };
  const price = (unitPrice: string) => ({ prices: [{ itemId: "", unitPrice }] });
  it("价格里写的币种和这一单不一样：不存，说清楚", async () => {
    expect(await typed("CNY", price("$12"))).toEqual([expect.stringMatching(/^400 .*USD.*CNY/), "CNY", 10, 10]);
    expect(await typed("CNY", { amount: "$12" })).toEqual([expect.stringMatching(/^400 .*USD.*CNY/), "CNY", 10, 10]);
    expect(await typed("CNY", { amount: "$12", currency: "USD" })).toEqual(["存上了", "USD", 12, 10]);
    expect(await typed("USD", price("$12"))).toEqual(["存上了", "USD", 10, 12]);
  });
  it("订单没币种：跟着写的走；几处写得不一样，不存", async () => {
    expect(await typed(null, price("$12"))).toEqual(["存上了", "USD", 10, 12]);
    expect(await typed(null, { amount: "€12" })).toEqual(["存上了", "EUR", 12, 10]);
    expect(await typed(null, { amount: "€12", ...price("$12") })).toEqual([expect.stringMatching(/^400 /), null, 10, 10]);
    expect(await typed(null, price("12"))).toEqual(["存上了", null, 10, 12]);
  });
  it("只改币种：成本按新的算", async () => {
    expect(await typed("JPY", { currency: "CNY" })).toEqual(["存上了", "CNY", 10, 10]);
    const [o] = await db.select().from(orders);
    expect((await units(o!.id))[0]!.itemCostCny).toBe("10.00");
  });

  it("锁定过汇率的单改了币种：旧汇率不能接着用；币种没变的留着", async () => {
    const o = await order([{ name: "DEMO A" }], ["delivered"], { currency: "JPY", amount: "1000" });
    await db.update(orders).set({ fxRate: "0.05" }).where(eq(orders.id, o.id));
    expect((await units(o.id))[0]!.itemCostCny).toBe("50.00");
    await save(o.id, { ...asIs(await view(o.id)), amount: "2000", currency: "JPY" });
    expect((await units(o.id))[0]!.itemCostCny).toBe("100.00");
    await save(o.id, { ...asIs(await view(o.id)), currency: "CNY" });
    expect((await db.select().from(orders).where(eq(orders.id, o.id)))[0]!.fxRate).toBeNull();
    expect((await units(o.id))[0]!.itemCostCny).toBe("2000.00");
  });
});

describe("没有包裹的旧单", () => {
  it("写着「已签收」的，只改价格：还是已签收，货还在手", async () => {
    const o = await order([{ name: "DEMO A" }], []);
    await db.update(orders).set({ status: "已签收" }).where(eq(orders.id, o.id));
    expect(await short(o.id, o.boxes)).toEqual(["DEMO A 包裹0 inhand 400"]);
    await save(o.id, { ...asIs(await view(o.id)), prices: [{ itemId: o.items[0]!, unitPrice: "5" }] });
    expect((await db.select().from(orders).where(eq(orders.id, o.id)))[0]!.status).toBe("已签收");
    expect(await short(o.id, o.boxes)).toEqual(["DEMO A 包裹0 inhand 400"]);
  });
});

describe("件数对不上的", () => {
  it("3 件改成了 2 件、原来分的 2 + 1 没动：能打开、看得到都有几件、改好能存", async () => {
    const o = await order([{ name: "DEMO A", quantity: 3 }], ["in_transit", "in_transit"], { at: [[0, 0, 2], [0, 1, 1]] });
    await db.update(orderItems).set({ quantity: 2 }).where(eq(orderItems.id, o.items[0]!));
    const v = await view(o.id);
    expect([v.items[0]!.quantity, v.parcels.map((p) => p.items[0]!.quantity)]).toEqual([2, [2, 1]]);
    expect(await why(o.id, asIs(v))).toContain("一共 2 件，分到包裹里的有 3 件");
    await save(o.id, { ...asIs(v), parcels: o.boxes.map((id) => ({ id, items: [put(o.items[0]!)] })) });
    expect((await short(o.id, o.boxes)).sort()).toEqual(["DEMO A 包裹1 transit 200", "DEMO A 包裹2 transit 200"]);
    expect(await units(o.id)).toHaveLength(2);
  });
});

describe("承运商和单号", () => {
  it("还没单号的包裹先记承运商：写法统一，运输段也是同一家", async () => {
    const o = await order([{ name: "DEMO A" }], ["in_transit"]);
    const v = await view(o.id);
    const r = await save(o.id, { ...asIs(v), parcels: [...asIs(v).parcels, { trackingNo: "", carrier: "yamato", items: [] }] });
    const blank = r.parcels[1]!;
    expect(blank.carrier).toBe("黑猫（Yamato）");
    const next = await save(o.id, { ...asIs(r), parcels: [asIs(r).parcels[0]!, { id: blank.id, carrier: "sagawa", items: [] }] });
    expect(next.parcels[1]!.carrier).toBe("佐川急便");
    expect((await db.select().from(packageLegs).where(eq(packageLegs.packageId, blank.id))).map((l) => l.carrier)).toEqual(["佐川急便"]);
  });

  it("一单已经有二十多个包裹：不能再加，可是还能改价格", async () => {
    const o = await order([{ name: "DEMO A" }], Array.from({ length: 22 }, () => "in_transit"));
    const v = await view(o.id);
    expect(await why(o.id, { ...asIs(v), prices: [{ itemId: o.items[0]!, unitPrice: "5" }] })).toBe("存上了");
    expect(await why(o.id, { ...asIs(await view(o.id)), parcels: [{ trackingNo: "DEMOMORE1", items: [] }] })).toContain("最多 20 个");
  });

  it("记一条操作：看得出改了什么", async () => {
    const o = await order([{ name: "DEMO A", unitPrice: "300" }], ["in_transit"]);
    const v = await view(o.id);
    await saveParcels(db, o.id, { ...asIs(v), prices: [{ itemId: o.items[0]!, unitPrice: "5" }] });
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "order.parcels"));
    expect(logs.map((l) => l.summary)).toEqual(["改了 1 样的价格"]);
  });
});

describe("改件数、补商品", () => {
  const status = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!.status;
  const packed = async (o: { items: string[] }) => (await db.select().from(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, o.items))).map((a) => a.quantity);

  it("同名的两行、分在两个包裹里的（分开买的）：一行改成 2 件，还是两样，库存 3 件", async () => {
    const o = await order([{ name: "DEMO 杯子" }, { name: "DEMO 杯子" }], ["in_transit", "in_transit"], { at: [[0, 0, 1], [1, 1, 1]] });
    const v = await view(o.id);
    expect(v.items).toHaveLength(2);
    const first = v.parcels[0]!.items[0]!.itemId;
    const r = await save(o.id, { ...asIs(v), counts: [{ itemId: first, quantity: 2 }], parcels: v.parcels.map((p, i) => ({ id: p.id, items: [put(p.items[0]!.itemId, i ? 1 : 2)] })) });
    expect(r.items.map((i) => i.quantity).sort()).toEqual([1, 2]);
    expect((await units(o.id)).map((u) => o.boxes.indexOf(u.packageId!)).sort()).toEqual([0, 0, 1]);
  });

  it("重复读出来的两行：改件数一起改，库存照改的算", async () => {
    const o = await order([{ name: "DEMO 杯子", quantity: 2 }, { name: "DEMO 杯子", unitPrice: "80" }], ["in_transit"]);
    const v = await view(o.id);
    const id = v.items[0]!.id;
    for (const quantity of [1, 3]) {
      const now = await view(o.id);
      await save(o.id, { ...asIs(now), counts: [{ itemId: id, quantity }], parcels: [{ id: o.boxes[0]!, items: [put(id, quantity)] }] });
      expect(await units(o.id)).toHaveLength(quantity);
    }
  });

  it("一样 2 件、分配记在同名的两行上的：减到 1 件还是一样，不会拆成两样", async () => {
    const o = await order([{ name: "DEMO 杯子", quantity: 2 }, { name: "DEMO 杯子", quantity: 2 }], ["in_transit", "in_transit"], { at: [[0, 0, 1], [1, 1, 1]] });
    const v = await view(o.id);
    expect(v.items.map((i) => i.quantity)).toEqual([2]);
    const id = v.items[0]!.id;
    const r = await save(o.id, { ...asIs(v), counts: [{ itemId: id, quantity: 1 }], parcels: [{ id: o.boxes[0]!, items: [put(id)] }, { id: o.boxes[1]!, items: [] }] });
    expect(r.items.map((i) => i.quantity)).toEqual([1]);
    expect(await units(o.id)).toHaveLength(1);
  });

  it("一个包裹、以前分过：加到 2 件，都在这个包裹里，签收了的还是已签收", async () => {
    const o = await order([{ name: "DEMO A" }], ["delivered"], { at: [[0, 0, 1]] });
    expect(await status(o.id)).toBe("已签收");
    const r = await save(o.id, { ...asIs(await view(o.id)), counts: [{ itemId: o.items[0]!, quantity: 2 }], parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 2)] }] });
    expect(r.parcels[0]!.items).toEqual([put(o.items[0]!, 2)]);
    expect(await packed(o)).toEqual([2]);
    expect(await status(o.id)).toBe("已签收");
    expect(await short(o.id, o.boxes)).toEqual(["DEMO A 包裹1 inhand 200", "DEMO A 包裹1 inhand 200"]);
  });

  it("两个包裹都签收了、分好的：加 1 件没定在哪个，是部分签收；放进去就又是已签收", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2 }], ["delivered", "delivered"], { at: [[0, 0, 1], [0, 1, 1]] });
    const v = await view(o.id);
    const more = await save(o.id, { ...asIs(v), counts: [{ itemId: o.items[0]!, quantity: 3 }] });
    expect(await status(o.id)).toBe("部分签收");
    await save(o.id, { ...asIs(more), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 2)] }, { id: o.boxes[1]!, items: [put(o.items[0]!)] }] });
    expect(await status(o.id)).toBe("已签收");
  });

  it("没有包裹、写着「已签收」的旧单：改件数、补商品以后还是已签收，货都在手", async () => {
    const o = await order([{ name: "DEMO A" }], []);
    await db.update(orders).set({ status: "已签收" }).where(eq(orders.id, o.id));
    await save(o.id, { ...asIs(await view(o.id)), counts: [{ itemId: o.items[0]!, quantity: 2 }], newItems: [{ key: "new-1", name: "DEMO B", quantity: 1, unitPrice: null }] });
    expect(await status(o.id)).toBe("已签收");
    expect((await units(o.id)).map((u) => [u.name, u.place])).toEqual([["DEMO A", "inhand"], ["DEMO A", "inhand"], ["DEMO B", "inhand"]]);
  });

  it("卖掉的、上架的留着：减到够它们就行，再少不让；卖掉那件的利润跟着变", async () => {
    const o = await order([{ name: "DEMO A", quantity: 3 }], ["delivered"]);
    const [a, b] = await units(o.id);
    const sold = await sell(a!.id);
    await db.update(stockUnits).set({ saleState: "listed" }).where(eq(stockUnits.id, b!.id));
    const v = await view(o.id);
    const to = (quantity: number) => ({ ...asIs(v), counts: [{ itemId: o.items[0]!, quantity }], parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, quantity)] }] });
    expect(await why(o.id, to(1))).toContain("不能少于 2");
    await save(o.id, to(2));
    const now = await units(o.id);
    expect(now.map((u) => u.id).sort()).toEqual([a!.id, b!.id].sort());
    expect(now.some((u) => u.surplus)).toBe(false);
    expect(await sale(sold.id)).toMatchObject({ costTotal: "200.00", profit: "100.00" });
  });

  it("取消了的那样改不了件数；和它同名的能补一样，只算补的", async () => {
    const o = await order([{ name: "DEMO A" }, { name: "DEMO B", cancelled: true }], ["in_transit"]);
    const v = await view(o.id);
    expect(await why(o.id, { ...asIs(v), counts: [{ itemId: o.items[1]!, quantity: 2 }] })).toContain("已经取消了");
    await save(o.id, { ...asIs(v), newItems: [{ key: "n", name: "DEMO B", quantity: 2, unitPrice: null }], parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!), put("n", 2)] }] });
    expect((await units(o.id)).map((u) => u.name)).toEqual(["DEMO A", "DEMO B", "DEMO B"]);
  });

  it("整单取消了：不能补商品，说清楚；单还是已取消", async () => {
    const o = await order([{ name: "DEMO A" }], ["in_transit"]);
    await ok("POST", `/api/orders/${o.id}/cancel`, {});
    expect(await why(o.id, { ...asIs(await view(o.id)), newItems: [{ key: "n", name: "DEMO B", quantity: 1, unitPrice: null }] })).toContain("已经取消了");
    expect(await status(o.id)).toBe("已取消");
  });

  it("另一个包裹取消了，里面以前分过：不算「多了」，件数、价格照样能改", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2 }], ["in_transit", "cancelled"], { at: [[0, 0, 1], [0, 1, 1]] });
    const v = await view(o.id);
    expect(overShares(v.items, v.parcels)).toEqual([]);
    expect(await why(o.id, { ...asIs(v), prices: [{ itemId: o.items[0]!, unitPrice: "5" }] })).toBe("存上了");
    expect(await units(o.id)).toHaveLength(2);
  });

  it("新加的商品写着别的币种：不存；两个人同时补同一样，只有一个成", async () => {
    const o = await order([{ name: "DEMO A" }], ["in_transit"]);
    const v = await view(o.id);
    const add = (unitPrice: string) => ({ ...asIs(v), newItems: [{ key: "n", name: "DEMO B", quantity: 1, unitPrice }] });
    expect(await why(o.id, add("$12"))).toMatch(/USD.*CNY/);
    const r = await Promise.all([1, 2].map(() => call(db, "PUT", `/api/orders/${o.id}/parcels`, add("12"))));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await view(o.id)).items).toHaveLength(2);
  });

  it.each([[{ counts: 3 }], [{ counts: [null] }], [{ counts: {} }], [{ newItems: 3 }], [{ newItems: [null] }], [{ newItems: "ab" }], [{ newItems: [{ key: "n", name: {}, quantity: 1 }] }], [{ newItems: [{ key: "n", name: "DEMO B", quantity: 1, unitPrice: 5 }] }], [{ newItems: [{ key: "n", name: "DEMO B", quantity: "x" }] }]])("乱写的 %j：说不对，不是服务端出错", async (more) => {
    const o = await order([{ name: "DEMO A" }], ["in_transit"]);
    expect(await why(o.id, { ...asIs(await view(o.id)), ...more })).toMatch(/^400 .+/);
    expect((await view(o.id)).items).toHaveLength(1);
  });
});

describe("减件数碰上到手的货", () => {
  const day = new Date("2026-12-05T03:00:00Z");
  /** 3 件 A 都在签收了的包裹 1，12-05 到手；B 在路上的包裹 2 */
  async function three(quantity = 3) {
    const o = await order([{ name: "DEMO A", quantity, unitPrice: "100" }, { name: "DEMO B", unitPrice: "100" }], ["delivered", "in_transit"], { at: [[0, 0, quantity], [1, 1, 1]] });
    await units(o.id);
    await db.update(stockUnits).set({ receivedAt: day }).where(eq(stockUnits.orderItemId, o.items[0]!));
    return o;
  }
  const less = async (o: Awaited<ReturnType<typeof three>>, quantity: number, inBox = quantity) => save(o.id, { ...asIs(await view(o.id)), counts: [{ itemId: o.items[0]!, quantity }], parcels: [{ id: o.boxes[0]!, items: inBox ? [put(o.items[0]!, inBox)] : [] }, { id: o.boxes[1]!, items: [put(o.items[1]!)] }] });
  const left = async (o: Awaited<ReturnType<typeof three>>) => (await units(o.id)).filter((u) => u.name === "DEMO A").map((u) => `包裹${o.boxes.indexOf(u.packageId ?? "") + 1} ${u.place} ${u.receivedAt?.toISOString().slice(0, 10) ?? "没到手"}`);

  it("验过货的那件减掉了，留下的到手日期不变", async () => {
    const o = await three(2);
    await db.update(stockUnits).set({ checkedAt: day }).where(and(eq(stockUnits.orderItemId, o.items[0]!), eq(stockUnits.seq, 2)));
    await less(o, 1);
    expect(await left(o)).toEqual(["包裹1 inhand 2026-12-05"]);
  });
  it("单独记过费用的那件留下，到手日期不变", async () => {
    const o = await three(2);
    const second = (await units(o.id)).find((u) => u.name === "DEMO A" && u.seq === 2)!;
    await db.insert(costEntries).values({ scopeType: "unit", scopeId: second.id, kind: "other", amount: "10", currency: "CNY", paidAt: day });
    await less(o, 1);
    expect(await left(o)).toEqual(["包裹1 inhand 2026-12-05"]);
  });
  it("一件验过货、一件记过费用，减到 1 件：到手日期还在，费用跟到留下的那件上", async () => {
    const o = await three();
    const [first, second] = (await units(o.id)).filter((u) => u.name === "DEMO A");
    await db.update(stockUnits).set({ checkedAt: day }).where(eq(stockUnits.id, first!.id));
    await db.insert(costEntries).values({ scopeType: "unit", scopeId: second!.id, kind: "other", amount: "10", currency: "CNY", paidAt: day });
    await less(o, 1);
    expect(await left(o)).toEqual(["包裹1 inhand 2026-12-05"]);
    expect((await units(o.id)).filter((u) => u.name === "DEMO A").map((u) => Number(u.feesCny))).toEqual([10]);
  });
  it("以前分得比买的多：改对以后，在里面的几件到手日期都不变", async () => {
    const o = await three(2);
    await db.update(orderItemAllocations).set({ quantity: 3 }).where(eq(orderItemAllocations.orderItemId, o.items[0]!));
    await save(o.id, { ...asIs(await view(o.id)), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 2)] }] });
    expect(await left(o)).toEqual(["包裹1 inhand 2026-12-05", "包裹1 inhand 2026-12-05"]);
  });
  it("没到手的排在前面：减掉的是没到的，到手的那件连日期都留着", async () => {
    const o = await order([{ name: "DEMO A", quantity: 3, unitPrice: "100" }], ["delivered", "in_transit"], { at: [[0, 0, 1]] });
    const a = o.items[0]!;
    await units(o.id);
    await db.update(stockUnits).set({ packageId: null, receivedAt: null, place: "transit" }).where(eq(stockUnits.orderItemId, a));
    await db.update(stockUnits).set({ packageId: o.boxes[0]!, receivedAt: day, place: "inhand" }).where(and(eq(stockUnits.orderItemId, a), eq(stockUnits.seq, 3)));
    await save(o.id, { ...asIs(await view(o.id)), counts: [{ itemId: a, quantity: 2 }] });
    expect((await left(o)).sort()).toEqual(["包裹0 transit 没到手", "包裹1 inhand 2026-12-05"]);
    // 分在两个包裹里、去掉没到的那个
    const v = await view(o.id);
    await save(o.id, { ...asIs(v), counts: [{ itemId: a, quantity: 1 }] });
    expect(await left(o)).toEqual(["包裹1 inhand 2026-12-05"]);
  });
  it("减一件、又拿出来一件：剩下的一件在包裹里，一件不知道在哪", async () => {
    const o = await three();
    const v = await less(o, 2, 1);
    expect(v.parcels[0]!.items).toEqual([put(o.items[0]!, 1)]);
    expect((await left(o)).sort()).toEqual(["包裹0 transit 没到手", "包裹1 inhand 2026-12-05"]);
    expect((await view(o.id)).parcels[0]!.items).toEqual([put(o.items[0]!, 1)]);
  });
  it("本来就有一件没定的，再挪走一件：挪的是包裹里那件，没定的还是没定，刚存完和对过账都一样", async () => {
    const o = await order([{ name: "DEMO A", quantity: 4, unitPrice: "100" }], ["delivered", "in_transit"], { at: [[0, 0, 3]] });
    const a = o.items[0]!;
    // 没定的是第 1 件，到手的是后面三件
    await units(o.id);
    await db.update(stockUnits).set({ packageId: null, receivedAt: null, place: "transit" }).where(and(eq(stockUnits.orderItemId, a), eq(stockUnits.seq, 1)));
    await db.update(stockUnits).set({ packageId: o.boxes[0]!, receivedAt: day, place: "inhand" }).where(and(eq(stockUnits.orderItemId, a), ne(stockUnits.seq, 1)));
    const v = await view(o.id);
    expect(v.parcels.map((p) => p.items)).toEqual([[put(a, 3)], []]);
    const after = await save(o.id, { ...asIs(v), parcels: [{ id: o.boxes[0]!, items: [put(a, 2)] }, { id: o.boxes[1]!, items: [put(a, 1)] }] });
    const want = [[put(a, 2)], [put(a, 1)]];
    expect(after.parcels.map((p) => p.items)).toEqual(want);
    expect((await left({ ...o, items: [a] })).sort()).toEqual(["包裹0 transit 没到手", "包裹1 inhand 2026-12-05", "包裹1 inhand 2026-12-05", "包裹2 transit 没到手"]);
    expect((await view(o.id)).parcels.map((p) => p.items)).toEqual(want);
  });
  it("挪到新的包裹、又留一件没定：刚存完就和填的一样", async () => {
    const o = await three();
    const after = await save(o.id, { ...asIs(await view(o.id)), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 1)] }, { id: o.boxes[1]!, items: [put(o.items[1]!)] }, { trackingNo: "DEMOMOVE1", items: [put(o.items[0]!, 1)] }] });
    expect(after.parcels.map((p) => p.items.map((s) => s.quantity))).toEqual([[1], [1], [1]]);
    expect((await left(o)).sort()).toEqual(["包裹0 transit 没到手", "包裹0 transit 没到手", "包裹1 inhand 2026-12-05"]);
    expect((await view(o.id)).parcels.map((p) => p.items.map((s) => s.quantity))).toEqual([[1], [1], [1]]);
  });
});

describe("只剩一个包裹、还有货没选在哪", () => {
  /** A 在签收了的包裹 1；B 在路上的包裹 2，包裹 2 删掉了 */
  async function one() {
    const o = await order([{ name: "DEMO A", unitPrice: "100" }, { name: "DEMO B", quantity: 2, unitPrice: "150" }], ["delivered", "in_transit"], { at: [[0, 0, 1], [1, 1, 2]] });
    await units(o.id);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.boxes[1] }] });
    return o;
  }
  const rows = async (o: Awaited<ReturnType<typeof one>>) => (await db.select().from(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, o.items))).map((a) => `${o.items.indexOf(a.orderItemId)}:${a.quantity}`).sort();
  const status = async (o: { id: string }) => (await db.select().from(orders).where(eq(orders.id, o.id)))[0]!.status;

  it("原样存、只改价格：不算重新分，没选的还是没选，状态也不变", async () => {
    const o = await one();
    const [was, before] = [await status(o), await short(o.id, o.boxes)];
    await save(o.id, { ...asIs(await view(o.id)), prices: [{ itemId: o.items[1]!, unitPrice: "150.5" }] });
    expect(await rows(o)).toEqual(["0:1"]);
    expect(await status(o)).toBe(was);
    expect((await short(o.id, o.boxes)).map((s) => s.replace(/ [\d.]+$/, ""))).toEqual(before.map((s) => s.replace(/ [\d.]+$/, "")));
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "order.parcels"))).map((a) => (a.diff as { assigned: boolean }).assigned)).toEqual([false]);
  });
  it("没选的改件数还是没选，在里面的跟着加；补的一样放进去；再选进去就都在手", async () => {
    const o = await one();
    const v = await view(o.id);
    const more = await save(o.id, { ...asIs(v), counts: [{ itemId: o.items[0]!, quantity: 2 }, { itemId: o.items[1]!, quantity: 3 }], newItems: [{ key: "new-1", name: "DEMO C", quantity: 1, unitPrice: "5" }], parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 2), put("new-1")] }] });
    const c = more.items.find((i) => i.name === "DEMO C")!.id;
    expect(more.parcels[0]!.items.map((s) => s.quantity).sort()).toEqual([1, 2]);
    expect((await units(o.id)).map((u) => `${u.name} ${u.place}`)).toEqual(["DEMO A inhand", "DEMO A inhand", "DEMO B transit", "DEMO B transit", "DEMO B transit", "DEMO C inhand"]);
    expect(await status(o)).toBe("部分签收");
    await save(o.id, { ...asIs(more), parcels: [{ id: o.boxes[0]!, items: [put(o.items[0]!, 2), put(o.items[1]!, 3), put(c)] }] });
    expect((await units(o.id)).every((u) => u.place === "inhand" && u.packageId === o.boxes[0])).toBe(true);
    expect(await status(o)).toBe("已签收");
  });
  it("唯一的包裹取消了：只补商品说清楚先加包裹，一起加了新包裹就能存", async () => {
    const o = await order([{ name: "DEMO A" }], ["cancelled"]);
    expect(await status(o)).toBe("已取消");
    const v = await view(o.id);
    const newItems = [{ key: "new-1", name: "DEMO C", quantity: 1, unitPrice: "5" }];
    expect(await why(o.id, { ...asIs(v), newItems })).toContain("先加一个新的包裹");
    const again = await save(o.id, { ...asIs(v), newItems, parcels: [{ id: o.boxes[0]!, items: [] }, { trackingNo: "DEMOAGAIN1", items: [put(o.items[0]!), put("new-1")] }] });
    expect(again.parcels.map((p) => p.items.length)).toEqual([0, 2]);
    expect(await status(o)).not.toBe("已取消");
    expect((await units(o.id)).map((u) => `${u.name} ${u.place}`)).toEqual(["DEMO A transit", "DEMO C transit"]);
  });
});

describe("填着的时候，别处动了这一单（页面的存法接真的接口）", () => {
  beforeEach(() => vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const r = await call(db, init.method ?? "GET", url, init.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(r.text, { status: r.status });
  }));
  afterEach(() => void vi.unstubAllGlobals());
  const press = async (v: ParcelsView, form: ReturnType<typeof formOf>) => {
    const b = bodyOf(v, form);
    if (!b.ok) throw new Error(b.message);
    return trySave(v, form, b.body);
  };
  const again = (r: Awaited<ReturnType<typeof press>>) => {
    if ("done" in r) throw new Error("应该没存上");
    expect(r.text).toContain("别处改过");
    return r;
  };
  /** A 在包裹 1，2 件 B 在包裹 2；填了 B 3 件、每件 60 */
  async function typed() {
    const o = await order([{ name: "DEMO A", unitPrice: "100" }, { name: "DEMO B", quantity: 2, unitPrice: "50" }], ["delivered", "in_transit"], { at: [[0, 0, 1], [1, 1, 2]] });
    await units(o.id);
    const v = await view(o.id);
    const f = setQuantity(formOf(v), o.items[1]!, "3");
    return { o, v, b: o.items[1]!, form: setPrice(shown(v, f), f, o.items[1]!, "60") };
  }

  it("包裹 2 删掉了：不会卡住，件数、价格还在，选进剩下的包裹就能存", async () => {
    const { o, v, b, form } = await typed();
    expect((await deleteShipments(db, [{ orderId: o.id, packageId: o.boxes[1]! }], { actor: "test" })).ok).toBe(true);
    const r = again(await press(v, form));
    expect(r.view.parcels.map((p) => p.id)).toEqual([o.boxes[0]]);
    expect(r.form).toMatchObject({ counts: { [b]: "3" }, prices: { [b]: "60" }, put: { [b]: {} } });
    expect(await press(r.view, setCount(shown(r.view, r.form), r.form, b, o.boxes[0]!, 3))).toMatchObject({ done: { view: { parcels: [{ items: expect.arrayContaining([put(b, 3)]) }] } } });
  });
  it("删掉的包裹恢复回来了：不会说分多了、一直存不上", async () => {
    const { o, b } = await typed();
    const gone = await deleteShipments(db, [{ orderId: o.id, packageId: o.boxes[1]! }], { actor: "test" });
    if (!gone.ok) throw new Error(gone.message);
    const v = await view(o.id);
    const form = setCount(v, formOf(v), b, o.boxes[0]!, 2);
    await restoreTrash(db, [gone.deleted[0]!.id], { actor: "test" });
    const r = again(await press(v, form));
    expect(r.view.parcels).toHaveLength(2);
    // 填的是都在包裹 1，照填的
    expect(await press(r.view, r.form)).toMatchObject({ done: {} });
    expect((await view(o.id)).parcels.map((p) => p.items.find((s) => s.itemId === b)?.quantity ?? 0)).toEqual([2, 0]);
  });
  it("别处刚重新分过：没动过的照新的，不会悄悄盖回去", async () => {
    const { o, v, b } = await typed();
    const [a] = o.items;
    await ok("PUT", `/api/orders/${o.id}/allocations`, { allocations: [{ orderItemId: a, packageId: o.boxes[1], quantity: 1 }, { orderItemId: b, packageId: o.boxes[1], quantity: 2 }] });
    const r = again(await press(v, setPrice(v, formOf(v), b, "60")));
    expect(await press(r.view, r.form)).toMatchObject({ done: {} });
    expect((await view(o.id)).parcels.map((p) => p.items.length)).toEqual([0, 2]);
  });
  it("物流自己往前走了，不算改过，照样存上", async () => {
    const { o, v, form } = await typed();
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, o.boxes[1]!));
    await refreshOrderStatus(db, o.id);
    await units(o.id);
    expect(await press(v, form)).toMatchObject({ done: { view: { items: expect.arrayContaining([expect.objectContaining({ quantity: 3 })]) } } });
  });
});

describe("随机测试找出来的（orderParcelsFuzz）", () => {
  const statusOf = async (id: string) => (await db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]!.status;

  it("到了的货挪走一件、拿出来一件：存完返回的，和重新打开看到的一样", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2 }], ["delivered", "in_transit"], { at: [[0, 0, 2]] });
    await units(o.id);
    const saved = await save(o.id, { parcels: [{ id: o.boxes[0]!, items: [] }, { id: o.boxes[1]!, items: [put(o.items[0]!)] }] });
    expect(saved.parcels.map((p) => p.items)).toEqual([[], [put(o.items[0]!)]]);
    expect(await view(o.id)).toEqual(saved);
  });

  it("一个包裹拿出一件，另一个包裹的挪到第三个：到了的那件不留在原处", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2 }], ["in_transit", "delivered", "in_transit"], { at: [[0, 0, 1], [0, 1, 1]] });
    await units(o.id);
    const saved = await save(o.id, { parcels: [{ id: o.boxes[0]!, items: [] }, { id: o.boxes[1]!, items: [] }, { id: o.boxes[2]!, items: [put(o.items[0]!)] }] });
    expect(saved.parcels.map((p) => p.items)).toEqual([[], [], [put(o.items[0]!)]]);
    expect((await units(o.id)).map((u) => [o.boxes.indexOf(u.packageId ?? ""), u.place]).sort()).toEqual([[-1, "transit"], [2, "transit"]]);
  });

  it("卖掉的那件和到了的那件各在一个包裹，都拿出来、只放一件到第三个：到了的那件不留在原处", async () => {
    const o = await order([{ name: "DEMO A", quantity: 2 }], ["in_transit", "delivered", "in_transit"], { at: [[0, 0, 1], [0, 1, 1]] });
    const first = (await units(o.id)).find((u) => u.packageId === o.boxes[0])!;
    await sell(first.id);
    const saved = await save(o.id, { parcels: [{ id: o.boxes[0]!, items: [] }, { id: o.boxes[1]!, items: [] }, { id: o.boxes[2]!, items: [put(o.items[0]!)] }] });
    expect(saved.parcels.map((p) => p.items)).toEqual([[], [], [put(o.items[0]!)]]);
    expect((await units(o.id)).map((u) => [o.boxes.indexOf(u.packageId ?? ""), u.saleState]).sort()).toEqual([[-1, "unlisted"], [2, "sold"]]);
  });

  it("3 件里一件卖了又取消、一件卖着、一件上架，改成 2 件：留下卖着的和上架的", async () => {
    const o = await order([{ name: "DEMO A", quantity: 3 }], ["delivered"]);
    const [a, b, c] = await units(o.id);
    await ok("POST", `/api/sales/${(await sell(a!.id)).id}/cancel`, {});
    await sell(b!.id);
    const channelId = (await db.select().from(salesChannels)).find((x) => x.name === "闲鱼")!.id;
    await ok("POST", "/api/stock/list", { channelIds: [channelId], unitIds: [c!.id], price: "300" });
    await save(o.id, { counts: [{ itemId: o.items[0]!, quantity: 2 }], parcels: [{ id: o.boxes[0]!, items: [{ itemId: o.items[0]!, quantity: 2 }] }] });
    expect((await units(o.id)).filter((u) => !u.surplus).map((u) => u.id).sort()).toEqual([b!.id, c!.id].sort());
  });

  it("删掉一单里的一个包裹：状态照剩下的算，恢复以后回到原来；人写的状态不动，只剩取消了的包裹也不动", async () => {
    const drop = async (id: string, packageId: string) => {
      const r = await ok("POST", "/api/shipments/delete", { items: [{ orderId: id, packageId }] });
      return (r.deleted as { id: string }[])[0]!.id;
    };
    const at: [number, number, number][] = [[0, 0, 1], [1, 1, 1]];
    const o = await order([{ name: "DEMO A" }, { name: "DEMO B" }], ["delivered", "in_transit"], { at });
    expect(await statusOf(o.id)).toBe("部分签收");
    const gone = await drop(o.id, o.boxes[0]!);
    expect(await statusOf(o.id)).toBe("运输中");
    await ok("POST", "/api/trash/restore", { ids: [gone] });
    expect(await statusOf(o.id)).toBe("部分签收");

    const byHand = await order([{ name: "DEMO A" }, { name: "DEMO B" }], ["in_transit", "in_transit"], { at });
    await db.update(orders).set({ status: "已完成" }).where(eq(orders.id, byHand.id));
    await drop(byHand.id, byHand.boxes[0]!);
    expect(await statusOf(byHand.id)).toBe("已完成");

    const off = await order([{ name: "DEMO A" }], ["in_transit", "cancelled"]);
    const was = await statusOf(off.id);
    await drop(off.id, off.boxes[0]!);
    expect(await statusOf(off.id)).toBe(was);
    expect(await units(off.id)).toHaveLength(1);
  });
});
