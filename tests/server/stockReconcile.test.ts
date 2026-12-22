/** v3 库存对账：件数、位置、成本跟着订单走；动过的件不乱删；各件加起来等于实付。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { consolidationPackages, consolidations, costEntries, orderItemAllocations, orderItems, orderPackages, orders, packages, saleLines, sales, stockMoves, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { ensureStock, reconcileStats, reconcileStock } from "../../server/services/stock/reconcile.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
}, 60_000);
afterEach(() => client.close());

type Item = { name: string; quantity?: number; unitPrice?: string };
async function order(items: Item[], o: { amount?: string; createdAt?: Date; stages?: string[] } = {}) {
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", currency: "CNY", amount: o.amount, createdAt: o.createdAt ?? new Date("2026-06-01") }).returning();
  const its = await db.insert(orderItems).values(items.map((i) => ({ orderId: row!.id, ...i }))).returning();
  const pkgs = [];
  for (const stage of o.stages ?? []) {
    const [p] = await db.insert(packages).values({ stage }).returning();
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: p!.id });
    pkgs.push(p!);
  }
  return { id: row!.id, items: its, pkgs };
}
const units = () => db.select().from(stockUnits).orderBy(stockUnits.orderItemId, stockUnits.seq);
const sum = (l: { costCny: string | null }[]) => Math.round(l.reduce((a, u) => a + Number(u.costCny), 0) * 100) / 100;

describe("库存对账", () => {
  it("一单 3 件是 3 行，摊到分，加起来等于实付；再对一次什么也不写", async () => {
    await order([{ name: "DEMO 杯子", quantity: 3 }], { amount: "100", stages: ["in_transit"] });
    await ensureStock(db);
    const list = await units();
    expect(list.map((u) => [u.seq, u.place, u.saleState, u.costCny])).toEqual([[1, "transit", "unlisted", "33.34"], [2, "transit", "unlisted", "33.33"], [3, "transit", "unlisted", "33.33"]]);
    expect(await reconcileStock(db)).toBe(false);
    const runs = reconcileStats.runs;
    await ensureStock(db);
    expect(reconcileStats.runs).toBe(runs);
  });

  it("没登记金额是「未填」不是 0；旧货标「约」", async () => {
    await order([{ name: "DEMO 无价" }]);
    await order([{ name: "DEMO 旧货" }], { amount: "50", createdAt: new Date("2025-06-01") });
    await ensureStock(db);
    const list = await units();
    expect(list.find((u) => u.costCny === null)).toMatchObject({ itemCostCny: null, costApprox: false });
    expect(list.find((u) => u.costCny === "50.00")).toMatchObject({ costApprox: true });
  });

  it("签收入库、到仓在仓；分配表说了算，没分清的按最慢的包裹", async () => {
    const a = await order([{ name: "DEMO A", quantity: 2 }], { amount: "10", stages: ["delivered", "at_warehouse"] });
    await ensureStock(db);
    expect((await units()).map((u) => [u.place, u.packageId])).toEqual([["warehouse", null], ["warehouse", null]]);
    await db.insert(orderItemAllocations).values(a.pkgs.map((p) => ({ orderItemId: a.items[0]!.id, packageId: p.id, quantity: 1 })));
    await ensureStock(db);
    const list = await units();
    expect(list.map((u) => u.place).sort()).toEqual(["inhand", "warehouse"]);
    expect(list.find((u) => u.place === "inhand")!.receivedAt).toBeInstanceOf(Date);
    expect((await db.select().from(stockMoves)).map((m) => m.reason)).toContain("签收入库");
  });

  it("合箱费用按商品价分到每件，单个包裹的税只进那个包裹；押金退回减成本", async () => {
    const a = await order([{ name: "DEMO A" }], { amount: "100", stages: ["at_warehouse"] });
    const b = await order([{ name: "DEMO B" }], { amount: "200", stages: ["at_warehouse"] });
    const [box] = await db.insert(consolidations).values({ status: "packed" }).returning();
    await db.insert(consolidationPackages).values([a, b].map((o) => ({ consolidationId: box!.id, packageId: o.pkgs[0]!.id, role: "inbound" })));
    const cost = { currency: "CNY", paidAt: new Date("2026-06-02") };
    await db.insert(costEntries).values([
      { ...cost, kind: "forwarding_fee", scopeType: "consolidation", scopeId: box!.id, amount: "30" },
      { ...cost, kind: "import_tax", scopeType: "package", scopeId: a.pkgs[0]!.id, amount: "7" },
      { ...cost, kind: "deposit_refund", scopeType: "package", scopeId: b.pkgs[0]!.id, amount: "5" },
    ]);
    await ensureStock(db);
    const list = await units();
    const of = (o: typeof a) => list.find((u) => u.orderItemId === o.items[0]!.id)!;
    expect([of(a).feesCny, of(a).costCny]).toEqual(["17.00", "117.00"]);
    expect([of(b).feesCny, of(b).costCny]).toEqual(["15.00", "215.00"]);
  });

  it("数量改大补件、改小去掉没动过的；动过的留着标多出来；同名重复行不重复算", async () => {
    const a = await order([{ name: "DEMO A", quantity: 3 }], { amount: "90" });
    await ensureStock(db);
    const first = await units();
    await db.update(stockUnits).set({ saleState: "listed" }).where(eq(stockUnits.id, first[2]!.id));
    await db.update(orderItems).set({ quantity: 2 }).where(eq(orderItems.id, a.items[0]!.id));
    await ensureStock(db);
    let list = await units();
    expect(list.map((u) => u.id)).toEqual([first[0]!.id, first[2]!.id]);
    expect(sum(list)).toBe(90);
    await db.insert(orderItems).values({ orderId: a.id, name: "demo  a", quantity: 1 });
    await ensureStock(db);
    expect(await units()).toHaveLength(2);
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, a.id));
    await ensureStock(db);
    list = await units();
    expect(list).toMatchObject([{ id: first[2]!.id, surplus: true, saleState: "listed" }]);
  });

  it("卖过的件删不掉订单；没卖过的跟着删。发货满 10 天自动转已实现", async () => {
    const a = await order([{ name: "DEMO A" }], { amount: "90" });
    const b = await order([{ name: "DEMO B" }], { amount: "10" });
    await ensureStock(db);
    const unit = (await units()).find((u) => u.orderItemId === a.items[0]!.id)!;
    const [sale] = await db.insert(sales).values({ soldAt: new Date(), price: "150", shippedAt: new Date(Date.now() - 11 * 86_400_000) }).returning();
    await db.insert(saleLines).values({ saleId: sale!.id, stockUnitId: unit.id });
    await expect(db.insert(saleLines).values({ saleId: sale!.id, stockUnitId: unit.id })).rejects.toThrow();
    await ensureStock(db);
    expect((await db.select().from(sales))[0]).toMatchObject({ status: "realized" });
    await expect(db.delete(orders).where(eq(orders.id, a.id))).rejects.toThrow();
    await db.delete(orders).where(eq(orders.id, b.id));
    expect(await units()).toHaveLength(1);
  });

  it("2000 单对一次账在 1.5 秒内，没变化时马上返回", async () => {
    const rows = await db.insert(orders).values(Array.from({ length: 2000 }, (_, i) => ({ platform: "Amazon.co.jp", currency: "CNY", amount: String(100 + i) }))).returning({ id: orders.id });
    await db.insert(orderItems).values(rows.map((r, i) => ({ orderId: r.id, name: `DEMO ${i}`, quantity: 1 + (i % 2) })));
    await ensureStock(db);
    expect(await units()).toHaveLength(3000);
    const t = performance.now();
    await reconcileStock(db);
    const ms = performance.now() - t;
    console.log(`对账 ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1500);
  }, 60_000);
});
