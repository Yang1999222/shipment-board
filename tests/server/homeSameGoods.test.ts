/** v3.13 首页「到手未上架」「压货」：同一单买的几件一样的并成一行，一次上架，点开看得到是哪几件。数据全是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import type { BoardToday, StockPage, StockUnitDetail, TodoGroup, TodoItem } from "../../shared/contracts/stock.ts";
import type { TodoKind } from "../../shared/domain/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orderPackages, orders, packages, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { StockDrawer } from "../../src/components/stock/StockDrawer.tsx";
import { TodoPanel } from "../../src/components/stock/TodoPanel.tsx";
import { fetchUnits, listUnits, unitKey } from "../../src/lib/stockApi.ts";
import { call } from "./googleFake.ts";

const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01T00:00:00Z") });
  // 页面上的请求直接交给路由
  vi.stubGlobal("fetch", async (path: string, init: { method?: string; body?: string } = {}) => {
    const r = await call(db, init.method ?? "GET", path, init.body ? JSON.parse(init.body) : undefined);
    return new Response(r.text, { status: r.status });
  });
}, 60_000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await client.close();
});
beforeEach(() => client.exec("truncate orders, packages, listings cascade"));

type Row = { name?: string; quantity?: number; price?: string | null };
async function order(...rows: Row[]) {
  const no = `DEMO-HOME-${++n}`;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: no, mergeKey: no, currency: "CNY", amount: "100", createdAt: new Date("2026-11-01T00:00:00Z") }).returning();
  await db.insert(orderItems).values(rows.map((r) => ({ orderId: o!.id, name: r.name ?? CUP, quantity: r.quantity ?? 1, unitPrice: r.price ?? null })));
  const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: `JD94200000${n}`, stage: "delivered" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  const units = (await stock(`order=${o!.id}`)).units;
  await db.update(stockUnits).set({ receivedAt: new Date("2026-12-20T04:00:00Z") }).where(eq(stockUnits.packageId, p!.id));
  return { id: o!.id, units: units.map((u) => u.id) };
}
const stock = async (q: string) => (await call(db, "GET", `/api/stock?status=all&size=200&${q}`)).json as StockPage;
const today = async () => (await call(db, "GET", "/api/board/today")).json as BoardToday;
const group = async (kind: TodoKind): Promise<TodoGroup> => (await today()).todos.find((t) => t.kind === kind)!;
const said = (g: TodoGroup) => g.items.map((i: TodoItem) => [i.title, i.pieces?.length ?? 1]);

describe("到手未上架", () => {
  it("同一单两件一样的并成一行，几件都带着；件数还是按件算", async () => {
    const o = await order({ quantity: 2 }, { name: LAMP });
    const g = await group("unlisted");
    expect(said(g)).toEqual(expect.arrayContaining([[`${CUP} 等 2 件`, 2], [LAMP, 1]]));
    expect(g.items).toHaveLength(2);
    expect(g.total).toBe(3);
    const two = g.items.find((i) => i.pieces)!;
    expect(two.detail).toBe("2026-12-20 到手");
    expect(two.pieces!.map((p) => p.no)).toEqual([1, 2]);
    expect(two.unitId).toBe(two.pieces![0]!.id);
    expect(o.units).toEqual(expect.arrayContaining(two.pieces!.map((p) => p.id)));
    // 一起上架：和点「上架」走的一样
    const units = await fetchUnits(two.pieces!.map((p) => p.id));
    expect(units.map((u) => u.id)).toEqual(two.pieces!.map((p) => p.id));
    await listUnits({ unitIds: units.map((u) => u.id), price: "120" });
    expect(said(await group("unlisted"))).toEqual([[LAMP, 1]]);
  });

  it("分两行填的，单价一样也并；单价不同、不是同一天到手、不是同一单的不并", async () => {
    await order({ price: "50" }, { price: "50.00" });
    expect(said(await group("unlisted"))).toEqual([[`${CUP} 等 2 件`, 2]]);
    expect((await group("unlisted")).items[0]!.pieces!.map((p) => p.no)).toEqual([1, 2]);

    await client.exec("truncate orders, packages cascade");
    await order({ price: "50" }, { price: "60" });
    expect(said(await group("unlisted"))).toEqual([[CUP, 1], [CUP, 1]]);

    await client.exec("truncate orders, packages cascade");
    const o = await order({ quantity: 2 });
    await db.update(stockUnits).set({ receivedAt: new Date("2026-12-21T04:00:00Z") }).where(eq(stockUnits.id, o.units[1]!));
    expect(said(await group("unlisted"))).toEqual([[CUP, 1], [CUP, 1]]);

    await client.exec("truncate orders, packages cascade");
    await order({});
    await order({});
    expect(said(await group("unlisted"))).toEqual([[CUP, 1], [CUP, 1]]);
  });

  it("少了一件（刚被删掉）：不悄悄只上架剩下的，说一声", async () => {
    const o = await order({ quantity: 2 });
    await expect(fetchUnits([o.units[0]!, "00000000-0000-4000-8000-000000000000"])).rejects.toThrow("刷新后再点");
  });
});

describe("压货、待验货", () => {
  const listed = async (ids: string[], price: string) => {
    await listUnits({ unitIds: ids, price });
    await db.execute(sql`UPDATE stock_units SET listed_at = now() - interval '40 days' WHERE sale_state = 'listed'`);
  };
  it("一起上架、挂牌价一样的并；上架的天数不同的不并", async () => {
    const o = await order({ quantity: 2 });
    await listed(o.units, "120");
    const g = await group("unsold");
    expect(said(g)).toEqual([[`${CUP} 等 2 件`, 2]]);
    expect(g.total).toBe(2);
    await db.execute(sql`UPDATE stock_units SET listed_at = now() - interval '45 days' WHERE id = ${o.units[0]}`);
    expect(said(await group("unsold"))).toEqual([[CUP, 1], [CUP, 1]]);
  });

  it("待验货的一件一行：点一下「验好了」只管这一件", async () => {
    const o = await order({ quantity: 2 });
    await call(db, "POST", "/api/stock/check", { unitIds: o.units, state: "need" });
    expect(said(await group("check"))).toEqual([[CUP, 1], [CUP, 1]]);
  });
});

describe("页面上", () => {
  const none = () => {};
  const show = (el: Parameters<typeof renderToStaticMarkup>[0], q = new QueryClient()) => renderToStaticMarkup(createElement(QueryClientProvider, { client: q }, el));

  it("一行写几件；「去批量处理」写的是件数，「再看」写的是行数", async () => {
    for (let i = 0; i < 6; i++) await order({ quantity: 2 });
    const html = show(createElement(TodoPanel, { today: await today(), trade: { full: true } as never, goStock: none, goSales: none }));
    expect(html).toContain('aria-pressed="true">到手未上架<small>12</small>');
    expect(html.match(/>上架 2 件</g)).toHaveLength(5);
    expect(html).toContain("再看 1 条");
    expect(html).not.toContain("去批量处理");
  });

  it("点开：几件换着看，写明下面的按钮只管选中的这件；只有一件的不出现", async () => {
    const o = await order({ quantity: 2 });
    const [item] = (await group("unlisted")).items;
    const q = new QueryClient();
    const detail = (await call(db, "GET", `/api/stock/units/${item!.unitId}`)).json as StockUnitDetail;
    q.setQueryData(unitKey(item!.unitId!), detail);
    const at = (pieces?: TodoItem["pieces"]) => show(createElement(StockDrawer, { id: item!.unitId!, pieces, trade: { full: false } as never, onClose: none }), q);
    expect(o.units).toContain(item!.unitId);
    const html = at(item!.pieces);
    expect(html).toContain('aria-pressed="true">第 1 件');
    expect(html).toContain('aria-pressed="false">第 2 件');
    expect(html).toContain("只管选中的这件");
    expect(at()).not.toContain("只管选中的这件");
  });
});
