/** 同名几行是分开买的，记下来就不再变：删包裹、解绑、合并、来信以后，件数、成本、利润都不跳。单号、金额、商品全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
import type { MailFix, StockPage } from "../../shared/contracts/stock.ts";
import type { TidySummary } from "../../shared/contracts/tidy.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, orderItemAllocations, orderItems, orderPackages, orders, packages, salesChannels, stockMoves, stockUnits } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { COST_MOVE, ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { importTable } from "../../server/services/tableImport.ts";
import { apartMarks, foldRepeats, type RepeatRow } from "../../shared/domain/stock.ts";
import { call } from "./googleFake.ts";

const [CUP, LAMP, NO] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "250-9700001-1000001"];
const [BOX1, BOX2, BOX3] = ["JD970000000011", "JD970000000022", "JD970000000033"];
let db: AppDb;
let client: PGlite;
let channelId = "";
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  channelId = (await db.select().from(salesChannels))[0]!.id;
}, 60_000);
afterAll(() => client.close());
beforeEach(() => client.exec("truncate orders, packages, cost_entries, sales, deleted_shipments, audit_logs, source_records cascade"));

const ok = async (method: string, path: string, body?: unknown) => {
  const r = await call(db, method, path, body);
  expect(r.status, r.text).toBe(200);
  return r.json;
};
type Line = [quantity: number, box: string, price?: string | null];
type Row = { orderItemId: string; packageId: string };
/** 表格导入：同名的几行各在各的包裹里，整单花了 1000 */
async function bought(lines: Line[], orderNo = NO) {
  const made = await importTable(db, lines.map(([quantity, trackingNo, unitPrice = null], i) => ({ row: i + 2, platform: "Amazon.co.jp", orderNo, currency: "CNY", name: CUP, quantity, unitPrice, trackingNo, carrier: "京东" })) as never) as (Row & { orderId: string })[];
  const id = made[0]!.orderId;
  await db.update(orders).set({ amount: "1000" }).where(eq(orders.id, id));
  await ensureStock(db);
  return { id, rows: made as Row[] };
}
const units = async () => {
  await ensureStock(db);
  expect(await reconcileStock(db), "再对一次账还有变化").toBe(false);
  return db.select().from(stockUnits).orderBy(stockUnits.orderItemId, stockUnits.seq);
};
const unitOf = async (row: Row, seq = 1) => (await units()).find((u) => u.orderItemId === row.orderItemId && u.seq === seq)!.id;
/** 看得到的全部：每一件在哪、花了多少、赚了多少，还有占用资金和单件费用记在谁头上 */
async function look() {
  const list = await units();
  const page = (await ok("GET", "/api/stock?status=all")) as StockPage;
  return {
    件: list.map((u) => ({ id: u.id, 行: u.orderItemId, 第几件: u.seq, 包裹: u.packageId, 位置: u.place, 状态: u.saleState, 多出来: u.surplus, 商品: u.itemCostCny, 费用: u.feesCny, 成本: u.costCny, 到手: u.receivedAt?.toISOString() ?? null })),
    利润: Object.fromEntries(page.units.map((u) => [u.id, u.profit])), 占用: page.capital,
    单件费用: (await db.select().from(costEntries).orderBy(costEntries.id)).map((c) => [c.scopeId, Number(c.amount), c.note]),
  };
}
const count = async () => (await units()).filter((u) => !u.surplus).length;
const sell = (id: string, price = "800") => ok("POST", "/api/sales", { channelId, unitIds: [id], price });
const fee = (id: string, amount: string) => ok("POST", `/api/stock/units/${id}/costs`, { kind: "other", amount, currency: "CNY", paidDay: "2026-12-10" });
const freight = (scopeId: string, amount: string) => db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId, amount, currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") });
const remove = async (orderId: string, packageId: string) => expect((await ok("POST", "/api/shipments/delete", { items: [{ orderId, packageId }] })).deleted).toHaveLength(1);
/** v3.11 起：里面有上架、卖出、出库的件，这个包裹不让单独删，什么都不变 */
const refused = async (orderId: string, packageId: string) => {
  const was = await look();
  const r = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId, packageId }] });
  expect([r.status, r.json.code]).toEqual([409, "stock_in_use"]);
  expect(await look()).toEqual(was);
};
const restore = async () => {
  const { items } = (await ok("GET", "/api/trash")) as { items: { id: string }[] };
  expect((await ok("POST", "/api/trash/restore", { ids: items.map((i) => i.id) })).failed).toEqual([]);
};
const allocate = (orderId: string, list: [row: Row | string, box: string, quantity: number][]) =>
  ok("PUT", `/api/orders/${orderId}/allocations`, { allocations: list.map(([row, packageId, quantity]) => ({ orderItemId: typeof row === "string" ? row : row.orderItemId, packageId, quantity })) });
const addBox = async (orderId: string, trackingNo: string, stage = "in_transit") => {
  const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo, stage }).returning();
  await db.insert(orderPackages).values({ orderId, packageId: p!.id });
  return p!.id;
};
async function mail(quantity: number, price?: string) {
  const { record } = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: "已订购：“DEMO”", sender: "auto-confirm@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${NO}\n* ${CUP}\n数量: ${quantity}\n${price ? `${price} CNY\n` : ""}`,
  });
  expect(await processSourceRecord(db, record.id)).toMatchObject({ ok: true });
}

/** 邮件建的单，同一样读成两行，被人各分到一个包裹 */
async function doubled(amount: string | null = "1000", by = "mail_job") {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NO, mergeKey: `demo｜${NO}`, status: "运输中", currency: "CNY", amount }).returning();
  await db.insert(auditLogs).values({ actor: by, action: "order.create", objectType: "order", objectId: o!.id, summary: "建单" });
  const items = await db.insert(orderItems).values([{ orderId: o!.id, name: CUP, quantity: 1, unitPrice: "1000" }, { orderId: o!.id, name: CUP, quantity: 1 }]).returning();
  const boxes = [await addBox(o!.id, BOX1), await addBox(o!.id, BOX2)];
  await allocate(o!.id, items.map((i, k) => [i.id, boxes[k]!, 1]));
  return o!.id;
}

describe("分开买的两行，删掉一个包裹", () => {
  it("一件卖了、另一件单独记过费用：卖出那件的包裹不让删；删另一个，件数、卖出那件的利润不变，恢复后和删之前一样", async () => {
    const { id, rows } = await bought([[1, BOX1, "100"], [1, BOX2]]);
    const [sold, other] = [await unitOf(rows[0]!), await unitOf(rows[1]!)];
    await sell(sold);
    await fee(other, "30");
    const was = await look();
    expect([was.件.length, was.利润[sold]]).toEqual([2, "300.00"]);
    await refused(id, rows[0]!.packageId);
    await remove(id, rows[1]!.packageId);
    const now = await look();
    expect(now.件.map((u) => [u.id, u.多出来, u.成本])).toEqual(was.件.map((u) => [u.id, false, u.成本]));
    expect([now.利润[sold], now.占用, now.单件费用]).toEqual([was.利润[sold], was.占用, was.单件费用]);
    await restore();
    expect(await look()).toEqual(was);
  });

  it.each([0, 1])("2 件加 1 件、另一行卖过一件，删第 %i 行的包裹：没有多出来的，也不新建；恢复后一样", async (which) => {
    const { id, rows } = await bought([[2, BOX1], [1, BOX2]]);
    await sell(await unitOf(rows[1 - which]!));
    const was = await look();
    await refused(id, rows[1 - which]!.packageId);
    await remove(id, rows[which]!.packageId);
    const now = await look();
    expect(now.件.map((u) => [u.id, u.多出来])).toEqual(was.件.map((u) => [u.id, false]));
    expect(now.利润).toEqual(was.利润);
    await restore();
    expect(await look()).toEqual(was);
  });

  it("反复删、恢复，再从单上解绑：一直是 2 件", async () => {
    const { id, rows } = await bought([[1, BOX1], [1, BOX2]]);
    const was = await look();
    for (let i = 0; i < 3; i++) {
      await remove(id, rows[i % 2]!.packageId);
      expect(await count()).toBe(2);
      await restore();
      expect(await look()).toEqual(was);
    }
    await ok("DELETE", `/api/orders/${id}/packages/${rows[1]!.packageId}`);
    expect(await count()).toBe(2);
  });

  it("两个包裹先后都删了，单子也跟着删：不管先恢复哪一条，都是 2 件", async () => {
    for (const first of [0, 1]) {
      await client.exec("truncate orders, packages, deleted_shipments cascade");
      const { id, rows } = await bought([[1, BOX1], [1, BOX2]]);
      for (const row of rows) await remove(id, row.packageId);
      const { items } = (await ok("GET", "/api/trash")) as { items: { id: string; packageId: string }[] };
      const one = items.find((t) => t.packageId === rows[first]!.packageId)!;
      await ok("POST", "/api/trash/restore", { ids: [one.id] });
      expect(await count()).toBe(2);
      if ((await ok("GET", "/api/trash")).items.length) await restore();
      expect((await units()).map((u) => [u.orderItemId, u.packageId]).sort()).toEqual(rows.map((r) => [r.orderItemId, r.packageId]).sort());
    }
  });

  it("记号只加自己那一格，别的留着；没删过包裹的单一行都不动", async () => {
    const { id, rows } = await bought([[1, BOX1], [1, BOX2]]);
    const raws = async () => (await db.select().from(orderItems).where(inArray(orderItems.id, rows.map((r) => r.orderItemId)))).map((r) => r.raw);
    expect(await raws()).toEqual([null, null]);
    await db.update(orderItems).set({ raw: { demo: 1 } }).where(eq(orderItems.id, rows[0]!.orderItemId));
    await remove(id, rows[1]!.packageId);
    expect(await raws()).toEqual(expect.arrayContaining([{ demo: 1, apart: true }, { apart: true }]));
    await restore();
    await allocate(id, [[rows[0]!, rows[0]!.packageId, 1]]);
    expect(await raws()).toEqual(expect.arrayContaining([{ demo: 1 }, null]));
  });
});

describe("怎么认「分开买」的记号", () => {
  const row = (id: string, o: Partial<RepeatRow> = {}): RepeatRow => ({ id, name: CUP, quantity: 1, unitPrice: null, sku: null, boxes: [], apart: null, ...o });
  const at = (...list: string[]) => list.map((packageId) => ({ packageId, quantity: 1 }));
  const count = (...rows: RepeatRow[]) => foldRepeats(rows).map((r) => [r.id, r.repeats]);
  it("两行都有：没有分配也是两份；没记号的那行归进来", () => {
    expect(count(row("a", { apart: true }), row("b", { apart: true }))).toEqual([["a", []], ["b", []]]);
    expect(count(row("a", { apart: true }), row("b", { apart: true }), row("c"))).toEqual([["a", ["c"]], ["b", []]]);
  });
  it("只有一行有，说明不了什么；改了名不再同名，记号不起作用", () => {
    expect(count(row("a", { apart: true }), row("b"))).toEqual([["a", ["b"]]]);
    expect(count(row("a", { apart: true }), row("b", { apart: true, name: LAMP }), row("c"))).toEqual([["a", ["c"]], ["b", []]]);
  });
  it("记过「不是」的，各在一个包裹里也还是一份", () => {
    expect(count(row("a", { apart: false, boxes: at("p1") }), row("b", { apart: false, boxes: at("p2") }))).toEqual([["a", ["b"]]]);
  });
  it("分配要没了：现在算分开买的都记上；少了包裹反倒像分开买的，记「不是」；都不变就不记", () => {
    const less = (gone: string) => (r: RepeatRow) => r.boxes.filter((b) => b.packageId !== gone);
    expect([...apartMarks([row("a", { boxes: at("p1") }), row("b", { boxes: at("p2") })], less("p2"))]).toEqual([["a", true], ["b", true]]);
    expect([...apartMarks([row("a", { boxes: at("p1", "p2") }), row("b", { boxes: at("p1", "p3") })], less("p1"))]).toEqual([["a", false], ["b", false]]);
    expect([...apartMarks([row("a", { boxes: at("p1") }), row("b")], less("p1"))]).toEqual([]);
    expect([...apartMarks([row("a", { apart: true }), row("b", { apart: true })], less("p1"))]).toEqual([]);
  });
});

describe("记下是分开买的以后", () => {
  async function marked() {
    const got = await bought([[1, BOX1], [1, BOX2]]);
    await remove(got.id, got.rows[1]!.packageId);
    expect(await count()).toBe(2);
    return got;
  }
  it.each([[2, undefined], [3, undefined], [3, "1000"], [5, undefined]] as const)("邮件建的单，确认信写 %i 件（单价 %s）：就是信里的件数", async (quantity, price) => {
    const id = await doubled();
    await db.update(orderItems).set({ unitPrice: null });
    await remove(id, (await db.select().from(orderPackages))[0]!.packageId);
    expect(await count()).toBe(2);
    await mail(quantity, price);
    expect(await count()).toBe(quantity);
    expect(((await ok("GET", "/api/stock/mail-check")).fixes as MailFix[]).flatMap((f) => f.lines)).toEqual([]);
  });
  it("「商品分配」照原样保存：不变；改过再保存：按保存的那份算", async () => {
    const { id, rows } = await marked();
    await allocate(id, [[rows[0]!, rows[0]!.packageId, 1]]);
    expect(await count()).toBe(2);
    await allocate(id, [[rows[1]!, rows[0]!.packageId, 1]]);
    expect(await count()).toBe(1);
  });
  it("页面上改名：两行一起改，还是 2 件；只有一行有记号、和别的商品撞了名：照旧并成一份", async () => {
    const { id, rows } = await marked();
    const { order } = await ok("GET", `/api/orders/${id}`);
    await ok("PATCH", `/api/orders/${id}`, { itemName: LAMP, expectedVersion: order.rowVersion });
    expect((await db.select().from(orderItems)).map((i) => i.name)).toEqual([LAMP, LAMP]);
    expect(await count()).toBe(2);
    await db.update(orderItems).set({ name: CUP }).where(eq(orderItems.id, rows[0]!.orderItemId));
    await db.insert(orderItems).values({ orderId: id, name: CUP, quantity: 1 });
    expect(await count()).toBe(2);
  });
});

describe("删了包裹又动过分配", () => {
  it("货改分到别的包裹，再恢复：分配不超过件数，还是 2 件", async () => {
    const { id, rows } = await bought([[2, BOX1]]);
    const box2 = await addBox(id, BOX2);
    const item = rows[0]!;
    await allocate(id, [[item, item.packageId, 1], [item, box2, 1]]);
    await remove(id, item.packageId);
    await allocate(id, [[item, box2, 2]]);
    await restore();
    expect((await db.select().from(orderItemAllocations)).map((a) => [a.packageId, a.quantity])).toEqual([[box2, 2]]);
    expect(await count()).toBe(2);
    // 带出来的几行照原样能保存
    await allocate(id, [[item, box2, 2]]);
  });
  it("删的时候分配就比件数多（后来件数改少了）：恢复时照原样放回", async () => {
    const { id, rows } = await bought([[2, BOX1]]);
    const box2 = await addBox(id, BOX2);
    const item = rows[0]!;
    await allocate(id, [[item, item.packageId, 1], [item, box2, 1]]);
    await db.update(orderItems).set({ quantity: 1 });
    const was = await look();
    await remove(id, item.packageId);
    await restore();
    expect([await look(), (await db.select().from(orderItemAllocations)).length]).toEqual([was, 2]);
  });
  it("取消了的那行：存着的照原样能保存，不能新分", async () => {
    const { id, rows } = await bought([[1, BOX1], [1, BOX2]]);
    const [a, b] = rows as [Row, Row];
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.id, b.orderItemId));
    await allocate(id, [[a, a.packageId, 1], [b, b.packageId, 1]]);
    expect(await db.select().from(orderItemAllocations)).toHaveLength(2);
    const r = await call(db, "PUT", `/api/orders/${id}/allocations`, { allocations: [{ orderItemId: b.orderItemId, packageId: a.packageId, quantity: 1 }] });
    expect([r.status, r.json.message]).toEqual([400, "已取消明细不能分配"]);
    expect(await db.select().from(orderItemAllocations)).toHaveLength(2);
  });
});

describe("合并把分开买的两行的包裹并掉", () => {
  /** 留下的单：两行各在一箱；合掉的单带来同单号的一箱 */
  async function pair(stage = "in_transit") {
    const keep = await bought([[1, BOX1], [1, BOX2]]);
    if (stage !== "in_transit") await db.update(packages).set({ stage }).where(eq(packages.id, keep.rows[1]!.packageId));
    const [drop] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `订单编号 ${NO}`, status: "运输中", currency: "CNY", amount: "1000" }).returning();
    await db.insert(orderItems).values({ orderId: drop!.id, name: CUP, quantity: 1 });
    await addBox(drop!.id, BOX2);
    await sell(await unitOf(keep.rows[1]!));
    return { keep, drop: drop!.id };
  }
  it.each(["in_transit", "cancelled"])("第二箱（%s）换成合进来的那个：还是 2 件，卖出的不丢；恢复后和原来一样", async (stage) => {
    const { keep, drop } = await pair(stage);
    const raws = async () => (await db.select().from(orderItems).orderBy(orderItems.id)).map((i) => i.raw);
    const was = [await look(), await raws()];
    await ok("POST", "/api/orders/merge", { keepId: keep.id, dropIds: [drop], itemsFrom: keep.id });
    const now = await units();
    expect(now.map((u) => [u.orderItemId, u.surplus]).sort()).toEqual(keep.rows.map((r) => [r.orderItemId, false]).sort());
    await restore();
    expect([await look(), await raws()]).toEqual(was);
  });
});

describe("件先坐回自己原来的包裹", () => {
  it.each([[1, 1], [1, 2], [2, 1], [2, 2]])("一行 2 件分两箱、运费 10 和 100，卖出第 %i 件，删第 %i 件的箱子（是卖出那件的就不让删）再恢复：卖出那件的包裹、利润不变", async (soldSeq, goneSeq) => {
    const { id, rows } = await bought([[2, BOX1]]);
    const box2 = await addBox(id, BOX2);
    await allocate(id, [[rows[0]!, rows[0]!.packageId, 1], [rows[0]!, box2, 1]]);
    await freight(rows[0]!.packageId, "10");
    await freight(box2, "100");
    await sell(await unitOf(rows[0]!, soldSeq));
    const was = await look();
    const box = was.件.find((u) => u.第几件 === goneSeq)!.包裹!;
    if (goneSeq === soldSeq) return refused(id, box);
    await remove(id, box);
    expect(await count()).toBe(2);
    await restore();
    expect(await look()).toEqual(was);
  });

  it("重新分配，原来的包裹还留着位子：卖出那件不挪", async () => {
    const { id, rows } = await bought([[2, BOX1]]);
    const [box2, box3] = [await addBox(id, BOX2), await addBox(id, BOX3)];
    const item = rows[0]!;
    await allocate(id, [[item, item.packageId, 2]]);
    const sold = await unitOf(item, 2);
    await sell(sold);
    await allocate(id, [[item, item.packageId, 1], [item, box2, 1]]);
    expect((await units()).find((u) => u.id === sold)!.packageId).toBe(item.packageId);
    await allocate(id, [[item, item.packageId, 1], [item, box3, 1]]);
    expect((await units()).find((u) => u.id === sold)!.packageId).toBe(item.packageId);
  });
});

describe("零头给哪一件是固定的", () => {
  /** 灯 3 件先对过账，再多一行杯 3 件：谁先有件，不影响谁拿零头 */
  it.each([["a", "b"], ["b", "a"]])("后来才多一行（编号 %s，原来的是 %s）：连着对两遍，第二遍什么都不改", async (late, early) => {
    const idOf = (x: string) => `${x}0000000-0000-4000-a000-000000000001`;
    const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NO, status: "运输中", currency: "CNY", amount: "1000" }).returning();
    await db.insert(orderItems).values({ id: idOf(early), orderId: o!.id, name: LAMP, quantity: 3 });
    for (const u of await units()) await sell(u.id);
    await db.insert(orderItems).values({ id: idOf(late), orderId: o!.id, name: CUP, quantity: 3 });
    await reconcileStock(db);
    expect(await reconcileStock(db)).toBe(false);
    expect((await units()).reduce((sum, u) => sum + Math.round(Number(u.costCny) * 100), 0)).toBe(100_000);
    // 卖出的三件：从 333.33 改成 166.67 上下，各记一条，不会先记一条再为一分钱记一条
    expect((await db.select().from(stockMoves)).filter((m) => m.reason === COST_MOVE)).toHaveLength(3);
  });

  it("去掉第 1 件、又加回来：新建的坐第 1 件的位子，对第二遍不变", async () => {
    const { rows } = await bought([[3, BOX1]]);
    await sell(await unitOf(rows[0]!, 3));
    const set = (quantity: number) => db.update(orderItems).set({ quantity }).where(eq(orderItems.id, rows[0]!.orderItemId));
    await set(1);
    expect((await units()).map((u) => u.seq)).toEqual([3]);
    await set(3);
    await reconcileStock(db);
    expect(await reconcileStock(db)).toBe(false);
    expect((await units()).map((u) => u.seq)).toEqual([1, 2, 3]);
  });

  it("一箱里有几单的货：别的单改过一个字，费用的零头不换人", async () => {
    const box = (await db.insert(packages).values({ carrier: "京东", trackingNo: BOX1, stage: "in_transit" }).returning())[0]!.id;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `250-970000${i}-1000001`, status: "运输中", currency: "CNY", amount: "100" }).returning();
      await db.insert(orderItems).values({ orderId: o!.id, name: CUP, quantity: 1 });
      await db.insert(orderPackages).values({ orderId: o!.id, packageId: box });
      ids.push(o!.id);
    }
    await freight(box, "10");
    const costs = async () => (await units()).map((u) => [u.id, u.costCny]);
    const was = await costs();
    expect(was.map((c) => c[1]).sort()).toEqual(["103.33", "103.33", "103.34"]);
    for (const id of ids) {
      await db.update(orders).set({ notes: `DEMO 改过 ${"长".repeat(3000)}` }).where(eq(orders.id, id));
      expect(await costs()).toEqual(was);
    }
  });
});

describe("按邮件核对：信里比单上同名几行加起来少", () => {
  const fixes = async () => (await ok("GET", "/api/stock/mail-check")).fixes as MailFix[];
  const tidy = async () => ((await ok("GET", "/api/tidy")) as TidySummary).items.find((i) => i.kind === "mail");

  it("提一句，算进「数据整理」；不能点「改」，点「就是这样」以后不再提", async () => {
    const id = await doubled();
    await mail(1);
    expect(await count()).toBe(2);
    expect(await fixes()).toMatchObject([{ orderId: id, lines: [], amount: null, looks: [{ name: CUP, rows: 2, have: 2, said: 1 }] }]);
    expect(await tidy()).toEqual({ kind: "mail", total: 1 });
    expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).status).toBe(409);
    expect(await count()).toBe(2);
    await ok("POST", "/api/stock/mail-check", { keep: [id] });
    expect([await fixes(), await tidy()]).toEqual([[], undefined]);
  });
  it("同一单还有别的要改：照样能改，改完只剩这一句", async () => {
    const id = await doubled(null);
    await mail(1, "1000");
    await db.update(orders).set({ amount: null }).where(eq(orders.id, id));
    await db.insert(orderItems).values({ orderId: id, name: LAMP, quantity: 1 });
    const { record } = await upsertSourceRecord(db, { source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 6, 0, n)), subject: "已订购：“DEMO”", sender: "auto-confirm@amazon.co.jp", rawText: `Amazon.co.jp\n订单编号 ${NO}\n* ${CUP}\n数量: 1\n1000 CNY\n* ${LAMP}\n数量: 2\n50 CNY\n` });
    await processSourceRecord(db, record.id);
    await db.update(orderItems).set({ quantity: 3 }).where(eq(orderItems.name, LAMP));
    const [f] = await fixes();
    expect([f!.lines.map((l) => [l.name, l.from, l.to]), f!.looks?.length]).toEqual([[[LAMP, 3, 2]], 1]);
    await ok("POST", "/api/stock/mail-check", { apply: [id] });
    expect((await fixes()).map((x) => [x.lines, x.looks?.length])).toEqual([[[], 1]]);
  });
  it("自己录的单不提；信里和单上一样多不提", async () => {
    await doubled("1000", "user");
    await mail(1);
    expect(await fixes()).toEqual([]);
    await client.exec("truncate orders, packages, source_records, audit_logs cascade");
    await doubled();
    await mail(2);
    expect(await fixes()).toEqual([]);
  });
});
