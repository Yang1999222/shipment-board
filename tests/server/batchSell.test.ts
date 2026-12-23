/** 一次记一批卖出：每件各一笔、整批回滚、重复提交、帮手。数据全是编造的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { BatchSellFail, BoardToday, SaleView, StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orderPackages, orders, packages, sales, salesChannels, stockMoves, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { shanghaiDay } from "../../server/services/fxRates.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let channelId: string;
const today = shanghaiDay(new Date());
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
  channelId = (await db.select().from(salesChannels)).find((c) => c.name === "闲鱼")!.id;
  await db.update(salesChannels).set({ defaultFeeRate: "1" }).where(eq(salesChannels.id, channelId));
}, 60_000);
afterEach(() => client.close());

async function order(name: string, quantity: number, amount: string | null) {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", currency: "CNY", amount, createdAt: new Date("2026-06-01") }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name, quantity });
  const [p] = await db.insert(packages).values({ stage: "delivered" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
}
const units = async () => ((await call(db, "GET", "/api/stock?status=all&size=200")).json as StockPage).units;
const batch = (body: Record<string, unknown>) => call(db, "POST", "/api/sales/batch", { channelId, state: "shipped", ...body });
const nothingWritten = async () => {
  expect(await db.select().from(sales)).toHaveLength(0);
  expect(await db.select().from(stockMoves).where(eq(stockMoves.to, "sold"))).toHaveLength(0);
  expect((await db.select().from(auditLogs)).filter((l) => l.action.startsWith("sale."))).toHaveLength(0);
  expect((await db.select().from(stockUnits)).every((u) => u.saleState === "unlisted")).toBe(true);
};

describe("一次记一批卖出", () => {
  it("每件各是一笔：手续费不填按费率，利润各算各的；没成本的不知道；交易成功进已实现；一条总的操作记录", async () => {
    await order("DEMO A", 2, "100");
    await order("DEMO B", 1, null);
    const us = await units();
    const [a1, a2] = us.filter((u) => u.name === "DEMO A");
    const b = us.find((u) => u.name === "DEMO B")!;
    const r = await batch({ state: "done", soldDay: today, rows: [{ unitId: a1!.id, price: "80" }, { unitId: a2!.id, price: "90", platformFee: "0", shippingFee: "8" }, { unitId: b.id, price: "1,200.50" }] });
    expect(r.status, r.text).toBe(200);
    const made = (r.json as { sales: SaleView[] }).sales;
    const of = (id: string) => made.find((s) => s.units[0]!.id === id)!;
    expect(made.map((s) => s.units.length)).toEqual([1, 1, 1]);
    expect(of(a1!.id)).toMatchObject({ price: "80.00", platformFee: "0.80", shippingFee: "0.00", profit: "29.20", status: "realized", soldDay: today, shippedDay: today });
    expect(of(a2!.id)).toMatchObject({ platformFee: "0.00", shippingFee: "8.00", profit: "32.00" });
    expect(of(b.id)).toMatchObject({ price: "1200.50", profit: null });
    expect(((await call(db, "GET", "/api/board/today")).json as BoardToday).profitMonth).toMatchObject({ realized: "61.20", expected: "0.00", unknown: 1 });
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "sale.batch"));
    expect(logs).toHaveLength(1);
    expect((logs[0]!.diff as { saleIds: string[] }).saleIds).toHaveLength(3);
  });

  it("状态：没发货的留在待发货，不能带运费；已经发货的算预计", async () => {
    await order("DEMO A", 2, "100");
    const [a, b] = await units();
    const bad = await batch({ state: "unshipped", rows: [{ unitId: a!.id, price: "80", shippingFee: "8" }] });
    expect(bad.status).toBe(400);
    await nothingWritten();
    const x = (await batch({ state: "unshipped", rows: [{ unitId: a!.id, price: "80", shippingFee: "0" }] })).json as { sales: SaleView[] };
    expect(x.sales[0]).toMatchObject({ status: "expected", shippedDay: null });
    const y = (await batch({ rows: [{ unitId: b!.id, price: "80" }] })).json as { sales: SaleView[] };
    expect(y.sales[0]).toMatchObject({ status: "expected", shippedDay: today });
  });

  it("有一行不行就全不写，说清是哪一行", async () => {
    await order("DEMO A", 2, "100");
    const [a, b] = await units();
    const good = { unitId: a!.id, price: "80" };
    const gone = "00000000-0000-4000-8000-000000000000";
    const cases: [Record<string, unknown>, number][] = [
      [{ unitId: gone, price: "80" }, 404], [{ unitId: b!.id, price: "" }, 400], [{ unitId: b!.id, price: "0" }, 400], [{ unitId: b!.id, price: "12.345" }, 400],
      [{ unitId: b!.id, price: "80", platformFee: "贵" }, 400], [{ unitId: b!.id, price: "80", shippingFee: "-1" }, 400], [{ unitId: a!.id, price: "80" }, 400],
    ];
    for (const [row, status] of cases) {
      const r = await batch({ rows: [good, row] });
      expect(r.status, JSON.stringify(row)).toBe(status);
      expect(r.json as BatchSellFail).toMatchObject({ row: 2, unitId: row.unitId });
      expect((r.json as BatchSellFail).message).toMatch(/^第 2 行：.*一笔都没有记。$/);
    }
    await nothingWritten();
  });

  it("整批的条件不对：渠道、停用的渠道、日期、状态、空的、超过 200 行", async () => {
    await order("DEMO A", 1, "100");
    const rows = [{ unitId: (await units())[0]!.id, price: "80" }];
    for (const body of [{ channelId: "x", rows }, { soldDay: "2099-01-01", rows }, { soldDay: "2026-02-31", rows }, { state: "x", rows }, { rows: [] }, { rows: Array.from({ length: 201 }, () => rows[0]) }, {}]) {
      const r = await batch(body);
      expect(r.status, r.text).toBe(400);
      expect((r.json as BatchSellFail).row).toBeUndefined();
    }
    await db.update(salesChannels).set({ disabled: true }).where(eq(salesChannels.id, channelId));
    expect((await batch({ rows })).status).toBe(400);
    await nothingWritten();
  });

  it("连点两次只记一遍；有一件别处刚卖掉，其余的也不记", async () => {
    await order("DEMO A", 3, "90");
    const [a, b, c] = await units();
    const rows = [a, b].map((u) => ({ unitId: u!.id, price: "80" }));
    const both = await Promise.all([batch({ rows }), batch({ rows })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await db.select().from(sales)).toHaveLength(2);
    const r = await batch({ rows: [{ unitId: c!.id, price: "80" }, rows[0]] });
    expect(r.status).toBe(409);
    expect((r.json as BatchSellFail).reason).toContain("已经卖出");
    expect(await db.select().from(sales)).toHaveLength(2);
    expect((await units()).find((u) => u.id === c!.id)!.saleState).toBe("unlisted");
  });

  it("帮手能记，看不到成本和利润；不能直接记交易成功", async () => {
    await order("DEMO A", 1, "4321.09");
    const rows = [{ unitId: (await units())[0]!.id, price: "80" }];
    await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
      expect((await batch({ state: "done", rows })).status).toBe(403);
      const r = await batch({ rows });
      expect(r.status).toBe(200);
      expect(r.text).not.toMatch(/"(cost|costTotal|profit|paid)"|4321/);
    });
    expect(await db.select().from(sales)).toHaveLength(1);
  });
});
