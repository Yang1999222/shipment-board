/** 补价格：哪些单没金额、一次补一批、只补空的、帮手进不来。数据全是编造的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { BoardToday, UnpricedOrders } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orders, stockUnits } from "../../server/db/schema.ts";
import { eq } from "drizzle-orm";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

type Extra = { platform?: string; amount?: string; currency?: string; orderNo?: string; status?: string; day?: string };
async function order(items: [string, number][], x: Extra = {}) {
  const [o] = await db.insert(orders).values({ platform: x.platform ?? "Amazon.co.jp", amount: x.amount ?? null, currency: x.currency ?? null, orderNo: x.orderNo ?? null, status: x.status ?? "待发货", orderedAt: new Date(`${x.day ?? "2026-12-01"}T04:00:00Z`) }).returning();
  for (const [name, quantity] of items) await db.insert(orderItems).values({ orderId: o!.id, name, quantity });
  return o!.id;
}
const unpriced = async () => (await call(db, "GET", "/api/stock/unpriced")).json as UnpricedOrders;
const fill = (items: unknown) => call(db, "POST", "/api/stock/order-cost", { items });

describe("没登记金额的订单", () => {
  it("一单一行；默认币种看站点；有金额没汇率的另外数；取消的、有价的、出库的不列", async () => {
    const jp = await order([["DEMO A", 2], ["DEMO B", 1]], { orderNo: "250-1111111-1111111", day: "2026-12-03" });
    const de = await order([["DEMO C", 1]], { platform: "Amazon.de", day: "2026-12-02" });
    const other = await order([["DEMO D", 1]], { platform: "DEMO 店", currency: "USD", day: "2026-12-01" });
    await order([["DEMO 有价", 1]], { amount: "100", currency: "CNY" });
    await order([["DEMO 没汇率", 1]], { amount: "100", currency: "XAF" });
    await order([["DEMO 取消", 1]], { status: "已取消" });
    const gone = await order([["DEMO 出库", 1]]);
    await unpriced();
    const [it] = await db.select().from(orderItems).where(eq(orderItems.orderId, gone));
    await db.update(stockUnits).set({ saleState: "written_off" }).where(eq(stockUnits.orderItemId, it!.id));
    const r = await unpriced();
    expect(r.noRate).toBe(1);
    expect(r.orders.map((o) => [o.orderId, o.currency, o.kinds, o.pieces, o.held])).toEqual([[jp, "JPY", 2, 3, true], [de, "EUR", 1, 1, true], [other, "USD", 1, 1, true]]);
  });

  it("补一批：占用资金跟着变，补过的不再列；已有的不覆盖；每单留一条操作记录", async () => {
    const a = await order([["DEMO A", 2]]);
    const b = await order([["DEMO B", 1]]);
    const c = await order([["DEMO C", 1]], { amount: "30", currency: "CNY" });
    expect(await call(db, "GET", "/api/board/today").then((r) => r.json as BoardToday)).toMatchObject({ capital: { total: "30.00" }, uncosted: 3 });
    const r = await fill([{ orderId: a, amount: "1,234.50", currency: "CNY" }, { orderId: c, amount: "999", currency: "CNY" }]);
    expect(r.json).toMatchObject({ changed: 1 });
    expect((await unpriced()).orders.map((o) => o.orderId)).toEqual([b]);
    expect(await call(db, "GET", "/api/board/today").then((x) => x.json as BoardToday)).toMatchObject({ capital: { total: "1264.50" }, uncosted: 1 });
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "order.fill_cost"))).map((l) => l.objectId)).toEqual([a]);
  });

  it("写法不对整批不存：欧洲逗号不会变成一百倍，日元没有小数", async () => {
    const a = await order([["DEMO A", 1]]);
    const b = await order([["DEMO B", 1]]);
    for (const bad of [{ amount: "49,99", currency: "EUR" }, { amount: "12.5", currency: "JPY" }, { amount: "0", currency: "JPY" }, { amount: "-5", currency: "USD" }])
      expect((await fill([{ orderId: a, amount: "10", currency: "CNY" }, { orderId: b, ...bad }])).status, JSON.stringify(bad)).toBe(400);
    expect((await unpriced()).orders).toHaveLength(2);
  });

  it("帮手看不到也补不了", async () => {
    const a = await order([["DEMO A", 1]]);
    await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
      expect((await call(db, "GET", "/api/stock/unpriced")).status).toBe(403);
      expect((await fill([{ orderId: a, amount: "10", currency: "CNY" }])).status).toBe(403);
    });
    expect((await unpriced()).orders).toHaveLength(1);
  });
});
