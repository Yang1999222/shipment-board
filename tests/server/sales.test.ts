/** v3 卖出：成交 → 发货 → 实现 / 取消 / 退货；利润、占用资金、首页和帮手看到的内容。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { COST_KEYS, PROFIT_KEYS, type BoardToday, type SalesSummary, type SaleView, type StockPage, type StockUnitDetail } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orderPackages, orders, packages, saleLines, salesChannels, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { projectForRole } from "../../server/services/stock/redact.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let xianyu: string;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
  xianyu = (await db.select().from(salesChannels)).find((c) => c.name === "闲鱼")!.id;
}, 60_000);
afterEach(() => client.close());

async function order(name: string, quantity: number, amount: string | null, stage: string, createdAt = new Date("2026-06-01")) {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", currency: "CNY", amount, createdAt }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name, quantity });
  const [p] = await db.insert(packages).values({ stage }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  return { orderId: o!.id, packageId: p!.id };
}
const get = async <T>(path: string) => (await call(db, "GET", path)).json as T;
const post = (path: string, body: unknown = {}) => call(db, "POST", path, body);
const stock = (q = "status=all") => get<StockPage>(`/api/stock?${q}`);
const sell = async (body: Record<string, unknown>) => {
  const r = await post("/api/sales", { channelId: xianyu, ...body });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return (r.json as { sale: SaleView }).sale;
};

describe("卖出", () => {
  it("买 3 件卖 1 件：资金只减 1 件，利润 = 售价 − 手续费 − 运费 − 成本", async () => {
    await order("DEMO 杯子", 3, "100", "delivered");
    const before = await stock();
    expect(before).toMatchObject({ total: 3, capital: { inhand: "100.00", total: "100.00" }, uncosted: 0 });
    const sale = await sell({ unitIds: [before.units[0]!.id], price: "80", platformFee: "1.6" });
    expect(sale).toMatchObject({ status: "expected", costTotal: "33.34", profit: "45.06" });
    expect((await stock()).capital!.total).toBe("66.66");
    const shipped = (await post(`/api/sales/${sale.id}/ship`, { shippingFee: "8" })).json as { sale: SaleView };
    expect(shipped.sale).toMatchObject({ profit: "37.06", shippingFee: "8.00" });
    expect((await post(`/api/sales/${sale.id}/ship`, {})).status).toBe(409);
    const today = await get<BoardToday>("/api/board/today");
    expect(today.profitMonth).toMatchObject({ expected: "37.06", realized: "0.00" });
    expect((await post(`/api/sales/${sale.id}/realize`)).status).toBe(200);
    expect((await get<BoardToday>("/api/board/today")).profitMonth).toMatchObject({ expected: "0.00", realized: "37.06" });
  });

  it("组合卖出一个利润；同一件不能卖两次；两个人同时卖只有一个成功", async () => {
    await order("DEMO A", 1, "100", "delivered");
    await order("DEMO B", 1, "50", "in_transit");
    await order("DEMO C", 1, "10", "delivered");
    const { units } = await stock();
    const id = (n: string) => units.find((u) => u.name === n)!.id;
    const combo = await sell({ unitIds: [id("DEMO A"), id("DEMO B")], price: "200", platformFee: "0" });
    expect(combo).toMatchObject({ costTotal: "150.00", profit: "50.00" });
    expect((await post("/api/sales", { channelId: xianyu, unitIds: [id("DEMO B")], price: "1" })).status).toBe(409);
    const both = await Promise.all([1, 2].map((n) => post("/api/sales", { channelId: xianyu, unitIds: [id("DEMO C")], price: String(n) })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const sum = await get<SalesSummary>("/api/sales/summary");
    expect(sum.byBrand![0]).toMatchObject({ combined: true });
  });

  it("没填成本：利润是「不知道」不是全额；补了金额就出来，不覆盖已有的", async () => {
    const { orderId } = await order("DEMO 无价", 1, null, "delivered");
    const { units, uncosted } = await stock();
    expect(uncosted).toBe(1);
    expect(units[0]!.cost!.total).toBeNull();
    const sale = await sell({ unitIds: [units[0]!.id], price: "80" });
    expect(sale).toMatchObject({ costTotal: null, profit: null });
    expect((await get<BoardToday>("/api/board/today")).profitMonth).toMatchObject({ expected: "0.00", unknown: 1 });
    expect((await post("/api/stock/order-cost", { items: [{ orderId, amount: "60", currency: "CNY" }] })).json).toMatchObject({ changed: 1 });
    expect((await post("/api/stock/order-cost", { items: [{ orderId, amount: "1", currency: "CNY" }] })).json).toMatchObject({ changed: 0 });
    const d = await get<StockUnitDetail>(`/api/stock/units/${units[0]!.id}`);
    expect(d.unit).toMatchObject({ profit: "20.00", saleState: "sold" });
    expect(d.moves.map((m) => m.to)).toContain("sold");
  });

  it("没发货只能取消，不计盈亏；发了货只能退货，亏手续费和运费，货回到在手要验", async () => {
    await order("DEMO A", 1, "100", "delivered");
    const id = (await stock()).units[0]!.id;
    const a = await sell({ unitIds: [id], price: "150", platformFee: "2" });
    expect((await post(`/api/sales/${a.id}/return`)).status).toBe(409);
    const cancelled = (await post(`/api/sales/${a.id}/cancel`)).json as { sale: SaleView };
    expect(cancelled.sale).toMatchObject({ status: "cancelled", profit: "0.00" });
    const b = await sell({ unitIds: [id], price: "150", platformFee: "2", shippingFee: "8" });
    expect((await post(`/api/sales/${b.id}/cancel`)).status).toBe(409);
    const back = (await post(`/api/sales/${b.id}/return`, { platformFee: "0" })).json as { sale: SaleView };
    expect(back.sale).toMatchObject({ status: "returned", profit: "-8.00" });
    const page = await stock();
    expect(page.units[0]).toMatchObject({ saleState: "unlisted", needsCheck: true, place: "inhand" });
    expect(page.capital!.total).toBe("100.00");
    expect((await db.select().from(saleLines)).every((l) => !l.active)).toBe(true);
    expect((await get<BoardToday>("/api/board/today")).profitMonth!.realized).toBe("-8.00");
  });

  it("改卖出要带版本号；金额、日期写错会说明", async () => {
    await order("DEMO A", 1, "100", "delivered");
    const id = (await stock()).units[0]!.id;
    for (const bad of [{ price: "abc" }, { price: "" }, { price: "1.234" }, { price: "10", soldDay: "2999-01-01" }, { price: "10", soldDay: "2026-02-31" }, { price: "10", channelId: "x" }])
      expect((await post("/api/sales", { channelId: xianyu, unitIds: [id], ...bad })).status).toBe(400);
    const s = await sell({ unitIds: [id], price: "150", externalOrderNo: "DEMO-1" });
    const ok = await call(db, "PATCH", `/api/sales/${s.id}`, { rowVersion: s.rowVersion, price: "160", soldDay: "2026-06-05" });
    expect(ok.json).toMatchObject({ sale: { price: "160.00", soldDay: "2026-06-05" } });
    expect((await call(db, "PATCH", `/api/sales/${s.id}`, { rowVersion: s.rowVersion, price: "170" })).status).toBe(409);
  });
});

describe("库存动作", () => {
  it("上架给编码，同款共用；再上架改价；下架编码还在；渠道默认费率自动算手续费", async () => {
    await order("DEMO 同款", 2, "100", "delivered");
    await order("DEMO  同款", 1, "40", "in_transit");
    const ids = (await stock()).units.map((u) => u.id);
    const r = (await post("/api/stock/list", { unitIds: ids, price: "99", channelIds: [xianyu] })).json as { listings: { sku: string; units: number }[] };
    expect(r.listings).toHaveLength(1);
    expect(r.listings[0]!.sku).toMatch(/^JP\d{4}-001$/);
    expect((await stock(`status=all&channel=${xianyu}`)).units.map((u) => u.listPrice)).toEqual(["99.00", "99.00", "99.00"]);
    await post("/api/stock/list", { unitIds: [ids[0]], price: "88" });
    await post("/api/stock/unlist", { unitIds: [ids[0]] });
    const unit = (await stock()).units.find((u) => u.id === ids[0])!;
    expect(unit).toMatchObject({ saleState: "unlisted", sku: r.listings[0]!.sku, listPrice: "88.00" });
    await db.update(salesChannels).set({ defaultFeeRate: "1.6" }).where(eq(salesChannels.id, xianyu));
    expect(await sell({ unitIds: [ids[1]], price: "100" })).toMatchObject({ platformFee: "1.60" });
    expect((await post("/api/stock/unlist", { unitIds: [ids[1]] })).status).toBe(409);
  });

  it("手动出库不算资金，撤销就回来；包裹到手走原来的签收", async () => {
    const { packageId } = await order("DEMO A", 2, "100", "in_transit");
    const ids = (await stock()).units.map((u) => u.id);
    expect((await post("/api/stock/write-off", { unitIds: [ids[0]], reason: "随便" })).status).toBe(400);
    expect((await post("/api/stock/write-off", { unitIds: [ids[0]], reason: "自用" })).json).toMatchObject({ changed: 1 });
    expect((await stock()).capital!.total).toBe("50.00");
    await post("/api/stock/restore", { unitIds: [ids[0]] });
    expect((await post("/api/stock/receive", { packageIds: [packageId] })).status).toBe(200);
    expect(await stock()).toMatchObject({ capital: { transit: "0.00", inhand: "100.00" }, counts: { inhand: 2 } });
  });

  it("首页：新货到手未上架要处理；旧货只计数不刷屏；押太久的提醒", async () => {
    await order("DEMO 新", 1, "10", "delivered");
    await order("DEMO 旧", 5, "50", "delivered", new Date("2025-06-01"));
    const today = await get<BoardToday>("/api/board/today");
    expect(today.oldUnsorted).toBe(5);
    expect(today.todos.find((t) => t.kind === "unlisted")).toMatchObject({ total: 1, items: [{ title: "DEMO 新" }] });
    const id = today.todos.find((t) => t.kind === "unlisted")!.items[0]!.unitId!;
    await post("/api/stock/list", { unitIds: [id], price: "20" });
    await db.update(stockUnits).set({ listedAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(stockUnits.id, id));
    expect((await get<BoardToday>("/api/board/today")).todos.find((t) => t.kind === "unsold")).toMatchObject({ total: 1 });
    expect((await stock("todo=unsold")).total).toBe(1);
  });
});

it("帮手拿到的内容里没有成本和利润，卖价还在", async () => {
  await order("DEMO A", 1, "100", "delivered");
  const id = (await stock()).units[0]!.id;
  await sell({ unitIds: [id], price: "150", shippingFee: "8" });
  for (const path of ["/api/stock?status=all", `/api/stock/units/${id}`, "/api/sales", "/api/board/today"]) {
    const text = JSON.stringify(projectForRole(await get(path), "helper"));
    for (const k of [...COST_KEYS, ...PROFIT_KEYS]) expect(text, `${path} ${k}`).not.toContain(`"${k}":`);
  }
  expect(JSON.stringify(projectForRole(await get("/api/sales"), "helper"))).toContain('"price":"150.00"');
});
