/** 同一样商品记成几行，库存只算一份（shared/domain/stock.ts 的 foldRepeats）：件、包裹、成本跟着谁。数据全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, orderItems, orderPackages, packages, salesChannels, stockUnits } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { createOrder, patchOrderFields } from "../../server/services/orders/writes.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { foldRepeats, type RepeatRow } from "../../shared/domain/stock.ts";
import { call } from "./googleFake.ts";

const [CUP, OLD] = ["DEMO 保温杯 500ml 白色", "DEMO 旧名字"];
let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(() => client.exec("truncate orders, packages, cost_entries, sales, deleted_shipments, audit_logs cascade"));

async function order(items: { name: string; quantity: number; unitPrice?: string }[], orderNo = `250-9700001-${1_000_000 + ++n}`) {
  const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo, currency: "CNY", amount: "1000", items } as Parameters<typeof createOrder>[1]);
  await ensureStock(db);
  return made.order!.id as string;
}
const linesOf = (orderId: string) => db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);
async function units(orderId: string) {
  await ensureStock(db);
  expect(await reconcileStock(db), "再对一次账还有变化").toBe(false);
  return db.select({ id: stockUnits.id, itemId: stockUnits.orderItemId, place: stockUnits.place, packageId: stockUnits.packageId, state: stockUnits.saleState, surplus: stockUnits.surplus, item: stockUnits.itemCostCny, fees: stockUnits.feesCny }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, orderId));
}
const box = async (orderId: string, stage: string) => {
  const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: `JD9700${String(++n).padStart(8, "0")}`, stage }).returning();
  await db.insert(orderPackages).values({ orderId, packageId: p!.id });
  return p!.id;
};
async function act(what: "sell" | "list", unitId: string) {
  const [ch] = await db.insert(salesChannels).values({ name: "DEMO 重复行", nameKey: "demo 重复行" }).onConflictDoUpdate({ target: salesChannels.nameKey, set: { name: "DEMO 重复行" } }).returning();
  const r = await call(db, "POST", what === "sell" ? "/api/sales" : "/api/stock/list", { unitIds: [unitId], price: "300", ...(what === "sell" ? { channelId: ch!.id } : { channelIds: [ch!.id] }) });
  if (r.status !== 200) throw new Error(`前提不成立 ${r.text}`);
}

describe("两行原来名字不同、各有一件，在页面上改成一样", () => {
  it.each([["卖了", "sell", "sold"], ["上架了", "list", "listed"]] as const)("%s没写价的那件：它还算数，不会变成多出来的；成本加起来还是这一单花的 1000", async (_, what, state) => {
    const id = await order([{ name: OLD, quantity: 1 }, { name: CUP, quantity: 1, unitPrice: "500" }]);
    const rows = await linesOf(id);
    const old = rows.find((r) => r.name === OLD)!;
    const mine = (await units(id)).find((u) => u.itemId === old.id)!;
    await act(what, mine.id);
    // 页面改的是列表里的第一行；改成另一行的名字
    const [first] = await db.select().from(orderItems).where(eq(orderItems.orderId, id));
    await patchOrderFields(db, id, { itemName: first!.name === OLD ? CUP : OLD });
    expect((await units(id)).map((u) => [u.id, u.state, u.surplus, Number(u.item)])).toEqual([[mine.id, state, false, 1000]]);
  });
});

describe("分包裹记在另一行", () => {
  /** 有件的一行没写价，另一行写了价；一个包裹在途，一个已签收，签收的那个有 30 元运费 */
  async function twoBoxes(quantity: number) {
    const id = await order([{ name: CUP, quantity }]);
    const [stocked] = await linesOf(id);
    const [other] = await db.insert(orderItems).values({ orderId: id, name: CUP, quantity, unitPrice: "500" }).returning();
    const [road, home] = [await box(id, "in_transit"), await box(id, "delivered")];
    await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: home, amount: "30", currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") });
    await ensureStock(db);
    return { id, stocked: stocked!.id, other: other!.id, road, home };
  }
  const split = async (orderId: string, list: [item: string, box: string, quantity: number][]) => {
    const r = await replaceOrderAllocations(db, orderId, { allocations: list.map(([orderItemId, packageId, quantity]) => ({ orderItemId, packageId, quantity })) });
    if (!r.ok) throw new Error(`前提不成立 ${JSON.stringify(r)}`);
  };
  const seen = async (id: string) => (await units(id)).map((u) => [u.packageId, u.place, Number(u.fees)]);

  it("在「商品分配」里分给了另一行：件跟着包裹走，包裹上的费用摊得到", async () => {
    const { id, other, home } = await twoBoxes(1);
    await split(id, [[other, home, 1]]);
    expect(await seen(id)).toEqual([[home, "inhand", 30]]);
  });

  it("两行各分了一部分：先按有件的那行，剩下的按另一行", async () => {
    const { id, stocked, other, road, home } = await twoBoxes(2);
    await split(id, [[stocked, road, 1], [other, home, 1]]);
    expect((await seen(id)).sort((a, b) => Number(a[2]) - Number(b[2]))).toEqual([[road, "transit", 0], [home, "inhand", 30]]);
  });

  it("合进来一张也分过包裹的：留下的那张已经分完了，不再多分；恢复后和原来一样", async () => {
    const no = "250-9700009-1000009";
    const { id: keep, other, home } = await twoBoxes(2);
    await split(keep, [[other, home, 2]]);
    const drop = await order([{ name: CUP, quantity: 2 }]);
    const [theirs, b1, b2] = [(await linesOf(drop))[0]!.id, await box(drop, "in_transit"), await box(drop, "in_transit")];
    await split(drop, [[theirs, b1, 1], [theirs, b2, 1]]);
    for (const [id, text] of [[keep, no], [drop, `订单编号 ${no}`]] as const) await client.query("update orders set order_no = $1, merge_key = $1 where id = $2", [text, id]);
    const was = [await seen(keep), (await seen(drop)).sort()];
    expect(was[0]).toEqual([[home, "inhand", 15], [home, "inhand", 15]]);
    const r = await call(db, "POST", "/api/orders/merge", { keepId: keep, dropIds: [drop], itemsFrom: keep });
    expect(r.status, r.text).toBe(200);
    expect(await seen(keep)).toEqual(was[0]);
    const { rows } = await client.query<{ id: string }>("select id from deleted_shipments");
    expect((await call(db, "POST", "/api/trash/restore", { ids: rows.map((x) => x.id) })).json.failed).toEqual([]);
    expect([await seen(keep), (await seen(drop)).sort()]).toEqual(was);
  });
});

describe("foldRepeats", () => {
  const row = (id: string, o: Partial<RepeatRow> = {}): RepeatRow => ({ id, name: CUP, quantity: 1, unitPrice: null, sku: null, ...o });
  const short = (rows: RepeatRow[], stocked?: (id: string) => number) => foldRepeats(rows, stocked).map((l) => [l.id, l.quantity, l.unitPrice, l.repeats, l.priceRow]);

  it("最多一行有标价：一份，按多的那行；有件的那行为准，标价照样认", () => {
    expect(short([row("a", { quantity: 4 }), row("b", { quantity: 7 })])).toEqual([["a", 7, null, ["b"], "a"]]);
    expect(short([row("a"), row("b", { unitPrice: "5" })])).toEqual([["b", 1, "5", ["a"], "b"]]);
    expect(short([row("a"), row("b", { unitPrice: "5" })], (id) => (id === "a" ? 2 : 0))).toEqual([["a", 1, "5", ["b"], "b"]]);
  });
  it("两行以上各有标价：分开买的，各算各的；哪行卖过都不影响件数", () => {
    const rows = [row("a", { unitPrice: "5" }), row("b", { unitPrice: "6", quantity: 2 }), row("c", { quantity: 3 })];
    const want = [["a", 3, "5", ["c"], "a"], ["b", 2, "6", [], "b"]];
    for (const sold of ["", "a", "b", "c"]) expect(short(rows, (id) => (id === sold ? 3 : 2))).toEqual(want);
  });
  it("取消了的、0 件的、名字不同的，各是各的", () => {
    expect(short([row("a", { cancelled: true }), row("b"), row("c", { quantity: 0 }), row("d", { name: OLD })]).map((l) => l[0])).toEqual(["a", "b", "c", "d"]);
  });
});
