/** 没有下单日期的单：各处写「录入」，成本里说明按录入那天的汇率算。单号、商品名都是编的。 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { orderDayText } from "../../shared/domain/orderDayText.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { fxRates, orders } from "../../server/db/schema.ts";
import { buildBill } from "../../server/services/bill.ts";
import { createOrder } from "../../server/services/orders.ts";
import { unpricedOrders } from "../../server/services/orders/fillAmounts.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { loadStock, stockUnitDetail } from "../../server/services/stock/view.ts";

let db: AppDb;
let client: { close: () => Promise<void> };
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.insert(fxRates).values({ day: "2026-12-03", source: "demo", rates: { CNY: "1", JPY: "20" }, fetchedAt: new Date() });
}, 60_000);
afterEach(() => client.close());

const add = async (orderNo: string, amount: string | null, orderedAt?: string) => {
  const { order } = await createOrder(db, { platform: "Amazon.co.jp", orderNo, currency: "JPY", amount: amount ?? undefined, orderedAt, items: [{ name: `DEMO ${orderNo}`, quantity: 1 }], actor: "user" });
  await db.update(orders).set({ createdAt: new Date("2026-12-03T04:00:00Z") }).where(eq(orders.id, (order as { id: string }).id));
  return (order as { id: string }).id;
};

it("库存、补价格、账单都分得出是下单那天还是录入那天", async () => {
  const [dated, bare] = [await add("250-9600031-1000031", "2000", "2026-12-02T04:00:00Z"), await add("250-9600032-1000032", "3000")];
  const free = await add("250-9600033-1000033", null);
  await ensureStock(db);
  const { units } = await loadStock(db);
  const day = (id: string) => { const u = units.find((x) => x.orderId === id)!; return orderDayText(u.orderedDay, u.dayRecorded); };
  expect([day(dated), day(bare)]).toEqual(["2026-12-02 下单", "2026-12-03 录入"]);

  const cost = async (id: string) => (await stockUnitDetail(db, units.find((u) => u.orderId === id)!.id))!.costLines[0]!.detail;
  expect(await cost(bare)).toContain("2026-12-03 汇率，没有下单日期，按录入那天");
  expect(await cost(dated)).not.toContain("录入");

  expect((await unpricedOrders(db, await loadStock(db))).orders.map((o) => [o.orderId, orderDayText(o.orderedDay, o.dayRecorded)])).toEqual([[free, "2026-12-03 录入"]]);
  expect((await buildBill(db, { year: 2026, fetchHistory: false })).orders.map((o) => [o.id, o.dayRecorded])).toEqual(expect.arrayContaining([[dated, undefined], [bare, true]]));
});
