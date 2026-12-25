/** 同一样商品记成几行，库存只算一份（shared/domain/stock.ts 的 foldRepeats）：件、包裹、成本跟着谁。数据全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, orderItemAllocations, orderItems, orderPackages, orders, packages, salesChannels, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, patchOrderFields } from "../../server/services/orders/writes.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { importTable } from "../../server/services/tableImport.ts";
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
beforeEach(() => client.exec("truncate orders, packages, cost_entries, sales, deleted_shipments, audit_logs, source_records cascade"));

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

describe("表格导入两行同名、各自分到不同包裹：分开买的，各算各的", () => {
  const [BOX1, BOX2] = ["JD970000000011", "JD970000000022"];
  /** prices：每行的标价；boxes：每行的单号。这一单一共花了 1000 */
  async function imported(prices: (string | null)[], boxes = [BOX1, BOX2], quantity = 1) {
    const orderNo = `250-9700001-${1_000_000 + ++n}`;
    const rows = prices.map((unitPrice, i) => ({ row: i + 2, platform: "Amazon.co.jp", orderNo, currency: "CNY", name: CUP, quantity, unitPrice, trackingNo: boxes[i], carrier: "京东" }));
    const made = await importTable(db, rows);
    expect(made.map((x) => x.status)).toEqual(rows.map(() => "created"));
    const id = made[0]!.orderId!;
    await db.update(orders).set({ amount: "1000" }).where(eq(orders.id, id));
    return { id, orderNo, rows: made as { orderItemId: string; packageId: string }[] };
  }
  const arrive = async (id: string) => expect((await call(db, "POST", `/api/packages/${id}/correct-stage`, { toStage: "delivered", reason: "DEMO 签收" })).status).toBe(200);
  const statusOf = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!.status;

  it.each([["只有一行写了价", ["100", null]], ["都没写价", [null, null]], ["都写了价", ["100", "100"]]] as [string, (string | null)[]][])("%s：2 件，各在各的包裹里，成本加起来是这一单花的", async (_, prices) => {
    const { id, rows } = await imported(prices);
    const got = await units(id);
    expect(got.map((u) => [u.itemId, u.packageId, u.surplus]).sort()).toEqual(rows.map((r) => [r.orderItemId, r.packageId, false]).sort());
    expect(got.reduce((sum, u) => sum + Number(u.item), 0)).toBe(1000);
  });

  it("只有一行写了价、这一单没记总额：没写价的那件按同名那行的标价算，标「约」；补上价以后按自己的", async () => {
    const { id, rows } = await imported(["100", null]);
    await db.update(orders).set({ amount: null }).where(eq(orders.id, id));
    const cost = async () => {
      await units(id);
      return (await db.select().from(stockUnits)).map((u) => [u.orderItemId, Number(u.itemCostCny), u.costApprox]).sort();
    };
    const [priced, blank] = rows.map((r) => r.orderItemId);
    expect(await cost()).toEqual([[priced, 100, false], [blank, 100, true]].sort());
    await db.update(orderItems).set({ unitPrice: "130" }).where(eq(orderItems.id, blank!));
    expect(await cost()).toEqual([[priced, 100, false], [blank, 130, false]].sort());
  });

  it("同一单里还有别的商品：总额照旧按标价分，别的商品的成本不会因为有一行没写价就变", async () => {
    const { id } = await imported(["100", null]);
    const [lamp] = await db.insert(orderItems).values({ orderId: id, name: OLD, quantity: 1, unitPrice: "800" }).returning();
    expect((await units(id)).map((u) => [u.itemId === lamp!.id, Number(u.item)]).sort()).toEqual([[false, 100], [false, 100], [true, 800]]);
  });

  it("在页面上改名：两行一起改，还是各算各的", async () => {
    const { id } = await imported(["100", null]);
    const r = await call(db, "PATCH", `/api/orders/${id}`, { itemName: "DEMO 新名字" });
    expect(r.status, r.text).toBe(200);
    expect((await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => i.name)).toEqual(["DEMO 新名字", "DEMO 新名字"]);
    expect(await units(id)).toHaveLength(2);
  });

  it("上架、卖出一件，件数和另一件都不变", async () => {
    const { id, rows } = await imported(["100", null]);
    for (const [i, what] of (["list", "sell"] as const).entries()) {
      await act(what, (await units(id)).find((u) => u.itemId === rows[i]!.orderItemId)!.id);
      expect((await units(id)).map((u) => [u.itemId, u.surplus]).sort()).toEqual(rows.map((r) => [r.orderItemId, false]).sort());
    }
  });

  it("以前并成一份、件都挂在一行下面，卖出过：件跟着包裹分回各行，卖出的不会变成多出来的", async () => {
    const { id, rows } = await imported(["100", null]);
    const [one, two] = rows as [(typeof rows)[number], (typeof rows)[number]];
    await db.update(orderItems).set({ quantity: 2 }).where(eq(orderItems.id, two.orderItemId));
    await db.update(orderItemAllocations).set({ quantity: 2 }).where(eq(orderItemAllocations.orderItemId, two.orderItemId));
    // 旧版本留下的样子：按多的那行算 2 件，都在第一行下面
    const [first, sold] = await db.insert(stockUnits).values([
      { orderItemId: one.orderItemId, seq: 1, packageId: one.packageId, place: "transit" },
      { orderItemId: one.orderItemId, seq: 2, packageId: two.packageId, place: "transit", saleState: "listed", needsCheck: true },
    ]).returning();
    const got = await units(id);
    expect(got.map((u) => [u.itemId, u.packageId, u.surplus]).sort()).toEqual([one, two, two].map((r) => [r.orderItemId, r.packageId, false]).sort());
    expect(got.find((u) => u.id === first!.id)).toMatchObject({ itemId: one.orderItemId, packageId: one.packageId });
    expect(got.find((u) => u.id === sold!.id)).toMatchObject({ itemId: two.orderItemId, packageId: two.packageId });
    expect(got.reduce((sum, u) => sum + Number(u.item), 0)).toBeCloseTo(1000, 5);
    expect((await db.select().from(stockUnits).where(eq(stockUnits.id, sold!.id)))[0]).toMatchObject({ saleState: "listed", needsCheck: true });
    expect(await ensureStock(db)).toBeFalsy();
  });

  it("卖出以后才去分配：卖出的那件挂在没分配的行下面，也归到分配了的行，不会变成多出来的", async () => {
    const id = await order([{ name: CUP, quantity: 1, unitPrice: "1000" }, { name: CUP, quantity: 1 }, { name: CUP, quantity: 1 }]);
    const [a, b, c] = (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).sort((x, y) => Number(y.unitPrice ?? 0) - Number(x.unitPrice ?? 0));
    const [sold] = await units(id);
    expect(sold!.itemId).toBe(a!.id);
    await act("sell", sold!.id);
    const [p1, p2] = [await box(id, "in_transit"), await box(id, "in_transit")];
    await db.insert(orderItemAllocations).values([{ orderItemId: b!.id, packageId: p1, quantity: 1 }, { orderItemId: c!.id, packageId: p2, quantity: 1 }]);
    const got = await units(id);
    expect(got.map((u) => [u.itemId, u.surplus]).sort()).toEqual([[b!.id, false], [c!.id, false]].sort());
    expect(got.map((u) => u.id)).toContain(sold!.id);
  });

  it("两行各有标价的是两样：一行多出来的卖出件，不挪到另一行去", async () => {
    const { id, rows } = await imported(["100", "200"], [BOX1, BOX2], 2);
    for (const u of (await units(id)).filter((x) => x.itemId === rows[0]!.orderItemId)) await act("sell", u.id);
    await db.update(orderItems).set({ quantity: 1 }).where(eq(orderItems.id, rows[0]!.orderItemId));
    await db.update(orderItems).set({ quantity: 3 }).where(eq(orderItems.id, rows[1]!.orderItemId));
    const got = await units(id);
    expect(got.filter((u) => u.itemId === rows[0]!.orderItemId).map((u) => u.surplus).sort()).toEqual([false, true]);
    expect(got.filter((u) => u.itemId === rows[1]!.orderItemId)).toHaveLength(3);
  });

  it("三行同名，两行在同一个包裹、一行在另一个：3 件", async () => {
    expect(await units((await imported([null, null, "100"], [BOX1, BOX1, BOX2])).id)).toHaveLength(3);
  });

  it.each([["只有一行写了价", ["1000", null]], ["都没写价", [null, null]], ["都写了价", ["1000", "1000"]]] as [string, (string | null)[]][])("%s：后来确认信写着 2 件，还是 2 件；「按邮件核对」也不提示", async (_, prices) => {
    const { id, orderNo } = await imported(prices);
    await units(id);
    const { record } = await upsertSourceRecord(db, {
      source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date("2026-12-05T00:00:00Z"), subject: "已订购：“DEMO”", sender: "auto-confirm@amazon.co.jp",
      rawText: `Amazon.co.jp\n订单编号 ${orderNo}\n* ${CUP}\n数量: 2\n1000 CNY\n`,
    });
    await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, record.id));
    expect(await processSourceRecord(db, record.id)).toMatchObject({ ok: true, orderId: id });
    expect(await units(id)).toHaveLength(2);
    expect((await call(db, "GET", "/api/stock/mail-check")).json.fixes).toEqual([]);
  });

  it("「重复订单」里写的件数和库存一样", async () => {
    const { id, orderNo } = await imported(["100", null]);
    const other = await order([{ name: CUP, quantity: 1 }]);
    await client.query("update orders set order_no = $1 where id = $2", [`订单编号 ${orderNo}`, other]);
    const [group] = (await call(db, "GET", "/api/orders/duplicates")).json.groups;
    expect(group.orders.find((o: { id: string }) => o.id === id).quantity).toBe(2);
    expect(await units(id)).toHaveLength(2);
  });

  it.each(["导入的那张", "另一张"])("和同单号的另一张合并，件数照%s：卖出的件不丢；恢复后两张都和原来一样", async (from) => {
    const { id: keep, orderNo, rows } = await imported(["100", null]);
    const drop = await order([{ name: CUP, quantity: 2 }]);
    await client.query("update orders set order_no = $1 where id = $2", [`订单编号 ${orderNo}`, drop]);
    const sold = (await units(keep)).find((u) => u.itemId === rows[1]!.orderItemId)!.id;
    await act("sell", sold);
    const look = async (id: string) => (await units(id)).map((u) => [u.itemId, u.packageId, u.place, u.state, u.surplus, u.item]).sort();
    const was = [await look(keep), await look(drop)];
    const r = await call(db, "POST", "/api/orders/merge", { keepId: keep, dropIds: [drop], itemsFrom: from === "导入的那张" ? keep : drop });
    expect(r.status, r.text).toBe(200);
    const now = await units(keep);
    expect(now.map((u) => [u.packageId, u.surplus]).sort()).toEqual(rows.map((x) => [x.packageId, false]).sort());
    expect(now.filter((u) => u.state === "sold").map((u) => u.id)).toEqual([sold]);
    const { rows: bin } = await client.query<{ id: string }>("select id from deleted_shipments");
    expect((await call(db, "POST", "/api/trash/restore", { ids: bin.map((x) => x.id) })).json.failed).toEqual([]);
    expect([await look(keep), await look(drop)]).toEqual(was);
  });

  it("一个包裹签收了是部分签收，两个都签收才算到齐", async () => {
    const { id, rows } = await imported(["100", null]);
    await arrive(rows[0]!.packageId);
    expect(await statusOf(id)).toBe("部分签收");
    await arrive(rows[1]!.packageId);
    expect(await statusOf(id)).toBe("已签收");
  });
});

describe("foldRepeats", () => {
  const row = (id: string, o: Partial<RepeatRow> = {}): RepeatRow => ({ id, name: CUP, quantity: 1, unitPrice: null, sku: null, boxes: [], apart: null, ...o });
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
  describe("分到了包裹的", () => {
    const at = (...list: [packageId: string, quantity: number][]) => ({ boxes: list.map(([packageId, quantity]) => ({ packageId, quantity })) });
    const count = (...rows: RepeatRow[]) => foldRepeats(rows).map((l) => [l.id, l.quantity, l.repeats]);

    it("各自分到不同包裹，加起来比一份多：分开买的；没分配的归到编号最小的那行", () => {
      expect(count(row("a", at(["p1", 1])), row("b", at(["p2", 1])))).toEqual([["a", 1, []], ["b", 1, []]]);
      expect(count(row("a", at(["p1", 1])), row("b", at(["p2", 1])), row("c"))).toEqual([["a", 1, ["c"]], ["b", 1, []]]);
    });
    it("一份拆在几个包裹里、分配记在两行上，或者还有没发的：还是一份", () => {
      expect(count(row("a", at(["p1", 1])), row("b", at(["p2", 1])), row("c", { quantity: 3 }))).toEqual([["a", 3, ["b", "c"]]]);
      expect(count(row("a", { quantity: 2, ...at(["p1", 1]) }), row("b", { quantity: 2, ...at(["p2", 1]) }))).toEqual([["a", 2, ["b"]]]);
    });
    it("都在同一个包裹，或只有一行分配过：分不出来，照旧一份", () => {
      expect(count(row("a", at(["p1", 1])), row("b", at(["p1", 1])))).toEqual([["a", 1, ["b"]]]);
      expect(count(row("a", at(["p1", 1])), row("b"))).toEqual([["a", 1, ["b"]]]);
    });
    it("标价补上、哪行卖过，都不影响件数", () => {
      const rows = [row("a", at(["p1", 1])), row("b", { unitPrice: "5", quantity: 2, ...at(["p2", 2]) }), row("c", { quantity: 2 })];
      for (const sold of ["", "a", "b", "c"]) for (const price of [null, "5"]) expect(foldRepeats([{ ...rows[0]!, unitPrice: price }, rows[1]!, rows[2]!], (id) => (id === sold ? 3 : 2)).map((l) => [l.id, l.quantity])).toEqual([["a", 2], ["b", 2]]);
    });
    it("只有没分配的那行有标价：标价给编号最小的那行用", () => {
      expect(short([row("a", at(["p1", 1])), row("b", at(["p2", 1])), row("c", { unitPrice: "5" })])).toEqual([["a", 1, "5", ["c"], "c"], ["b", 1, null, [], "b"]]);
    });
  });
  it("取消了的、0 件的、名字不同的，各是各的", () => {
    expect(short([row("a", { cancelled: true }), row("b"), row("c", { quantity: 0 }), row("d", { name: OLD })]).map((l) => l[0])).toEqual(["a", "b", "c", "d"]);
  });
});
