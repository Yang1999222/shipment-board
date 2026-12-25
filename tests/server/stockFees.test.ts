/** 单独记在一件货上的费用：件数改少、订单取消，费用不能跟着那件一起没了。单号、金额、商品全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, orderItems, orders, salesChannels, sourceRecords, stockMoves, stockUnits } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { patchOrderFields } from "../../server/services/orders/writes.ts";
import { COST_MOVE, ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const NO = "250-9700001-1000001";
const [CUP, LAMP] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"];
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

async function mail(kind: "确认" | "发货", quantity: number) {
  const { record } = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: kind === "确认" ? "已订购：“DEMO”" : "已发货：“DEMO”", sender: "auto-confirm@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${NO}\n* ${CUP}\n数量: ${quantity}\n900 JPY\n`,
  });
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, record.id));
  expect(await processSourceRecord(db, record.id)).toMatchObject({ ok: true });
}
/** 手动录的一单，花了 1000 */
async function order(...items: { name: string; quantity: number; unitPrice?: string }[]) {
  const r = await call(db, "POST", "/api/orders", { platform: "Amazon.co.jp", orderNo: NO, amount: "1000", currency: "CNY", items });
  await ensureStock(db);
  return r.json.order.id as string;
}
const units = async () => {
  await ensureStock(db);
  expect(await reconcileStock(db), "再对一次账还有变化").toBe(false);
  return db.select().from(stockUnits).orderBy(stockUnits.seq);
};
const itemOf = async (name: string) => (await db.select().from(orderItems).where(eq(orderItems.name, name)))[0]!.id;
const setQuantity = (name: string, quantity: number) => db.update(orderItems).set({ quantity }).where(eq(orderItems.name, name));
async function fee(unitId: string, amount: string, note?: string) {
  const r = await call(db, "POST", `/api/stock/units/${unitId}/costs`, { kind: "other", amount, currency: "CNY", paidDay: "2026-12-10", note });
  expect(r.status, r.text).toBe(200);
  await ensureStock(db); // 记完以后读过库存，成本里已经有这一笔
}
async function sell(unitId: string) {
  const [ch] = await db.insert(salesChannels).values({ name: "DEMO 费用", nameKey: "demo 费用" }).onConflictDoUpdate({ target: salesChannels.nameKey, set: { name: "DEMO 费用" } }).returning();
  const r = await call(db, "POST", "/api/sales", { unitIds: [unitId], price: "3000", channelId: ch!.id });
  expect(r.status, r.text).toBe(200);
}
/** 件的详情里列出来的费用 */
const listed = async (unitId: string) => ((await call(db, "GET", `/api/stock/units/${unitId}`)).json.costLines as { label: string; detail: string }[]).filter((l) => l.detail.startsWith("这一件")).map((l) => l.detail);
const brief = (list: Awaited<ReturnType<typeof units>>) => list.map((u) => [u.id, u.surplus, Number(u.feesCny)]);

describe("件数改少，去掉的那件单独记过费用", () => {
  it("两件都记过，后到的确认信写 1 件：两笔都在留下的那件上看得到，也算进成本", async () => {
    await mail("发货", 2);
    const [a, b] = await units();
    await fee(a!.id, "20", "DEMO 包装");
    await fee(b!.id, "30");
    await mail("确认", 1);
    const left = await units();
    expect(brief(left)).toEqual([[a!.id, false, 50]]);
    const seen = await listed(a!.id);
    expect(seen).toEqual([expect.stringContaining("20 CNY · DEMO 包装"), expect.stringMatching(/30 CNY · .*第 2 件/)]);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "cost.move"))).map((l) => [l.objectType, l.objectId])).toEqual([["unit", a!.id]]);
  });

  it("只有一件记过：留下的是记过的那件", async () => {
    await order({ name: CUP, quantity: 3 });
    const [, b] = await units();
    await fee(b!.id, "30");
    await setQuantity(CUP, 1);
    expect(brief(await units())).toEqual([[b!.id, false, 30]]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "cost.move"))).toEqual([]);
  });

  it("留下的那件卖过了：费用算到它头上，成本变动记一条", async () => {
    await order({ name: CUP, quantity: 2, unitPrice: "500" });
    const [a, b] = await units();
    await sell(a!.id);
    await fee(b!.id, "30");
    await setQuantity(CUP, 1);
    const left = await units();
    expect(left.map((u) => [u.id, u.saleState, u.surplus, Number(u.costCny)])).toEqual([[a!.id, "sold", false, 1030]]);
    expect((await db.select().from(stockMoves).where(eq(stockMoves.reason, COST_MOVE))).map((m) => [m.from, m.to])).toEqual([["500.00", "1030.00"]]);
  });

  it("还有没动过的件：先算到没动过的那件上，不改已经卖出那件的利润", async () => {
    await order({ name: CUP, quantity: 4 });
    const all = await units();
    await sell(all[0]!.id);
    for (const u of all.slice(1)) await fee(u.id, "10");
    await setQuantity(CUP, 2);
    expect(brief(await units())).toEqual([[all[0]!.id, false, 0], [all[1]!.id, false, 30]]);
  });

  it("两行改成同名、并成一份：另一行那件的费用跟到留下的那件上", async () => {
    const id = await order({ name: LAMP, quantity: 1 }, { name: CUP, quantity: 1, unitPrice: "500" });
    const lamp = await itemOf(LAMP);
    const [mine, other] = [(await units()).find((u) => u.orderItemId === lamp)!, (await units()).find((u) => u.orderItemId !== lamp)!];
    await fee(mine.id, "30");
    const [first] = await db.select().from(orderItems).where(eq(orderItems.orderId, id));
    await patchOrderFields(db, id, { itemName: first!.name === LAMP ? CUP : LAMP });
    expect(brief(await units())).toEqual([[other.id, false, 30]]);
  });

  it("留下的件是这次对账新建的：费用也跟得过去", async () => {
    const id = await order({ name: CUP, quantity: 1 });
    await fee((await units())[0]!.id, "30");
    await db.insert(orderItems).values(["500", "600"].map((unitPrice) => ({ orderId: id, name: CUP, quantity: 1, unitPrice })));
    const now = await units();
    expect(now.map((u) => Number(u.feesCny)).sort()).toEqual([0, 30]);
    expect((await db.select().from(costEntries))[0]!.scopeId).toBe(now.find((u) => Number(u.feesCny))!.id);
  });
});

describe("这样商品一件都不剩了", () => {
  it.each([["整单取消", async (id: string) => void (await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, id)))], ["只取消这一样", async () => void (await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.name, CUP)))]] as const)("%s：记过费用的那件留着，标成订单里没有了，不算到别的商品头上；没记过的照旧去掉", async (_, cancel) => {
    const id = await order({ name: CUP, quantity: 2 }, { name: LAMP, quantity: 1 });
    const cup = await itemOf(CUP);
    const [a] = (await units()).filter((u) => u.orderItemId === cup);
    await fee(a!.id, "30");
    await cancel(id);
    const now = await units();
    expect(brief(now.filter((u) => u.orderItemId === cup))).toEqual([[a!.id, true, 30]]);
    expect(now.filter((u) => u.orderItemId !== cup).map((u) => Number(u.feesCny))).toEqual(_ === "整单取消" ? [] : [0]);
    expect(await listed(a!.id)).toHaveLength(1);
  });

  it("取消又改回来：那件照常算数，费用还在；费用删掉以后再取消，就一起去掉", async () => {
    const id = await order({ name: CUP, quantity: 1 });
    const [a] = await units();
    await fee(a!.id, "30");
    const status = (to: string) => db.update(orders).set({ status: to }).where(eq(orders.id, id));
    await status("已取消");
    expect(brief(await units())).toEqual([[a!.id, true, 30]]);
    await status("运输中");
    expect(brief(await units())).toEqual([[a!.id, false, 30]]);
    await status("已取消");
    await units();
    const [cost] = await db.select().from(costEntries);
    expect((await call(db, "DELETE", `/api/costs/${cost!.id}`)).status).toBe(200);
    expect(await units()).toEqual([]);
  });
});
