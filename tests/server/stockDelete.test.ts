/* eslint-disable @typescript-eslint/no-explicit-any */
/** 库存表格里点「删除」（v3.13.0）：先看一眼一共几件，删了进最近删除，恢复后原样回来；上架、卖出的先拦下。数据是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { stockKey } from "../../src/lib/stockApi.ts";
import { OwnerStockPage } from "../../src/pages/OwnerStockPage.tsx";
import { StockPage } from "../../src/pages/StockPage.tsx";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

const make = async (orderNo: string, body: Record<string, unknown>) => (await call(db, "POST", "/api/orders", { platform: "Buy&Ship 转运", currency: "CNY", amount: "100", orderNo, ...body })).json.order;
const units = async (q: string) => (await call(db, "GET", `/api/stock?status=all&q=${q}`)).json.units as any[];
/** 页面上这一单在清单里的几行 */
const rows = (o: any) => (o.packages.length ? o.packages.map((p: any) => ({ orderId: o.id, packageId: p.id })) : [{ orderId: o.id, packageId: null }]);
const look = async (o: any) => (await call(db, "POST", "/api/shipments/delete/preview", { items: rows(o) })).json.preview;
const del = (o: any) => call(db, "POST", "/api/shipments/delete", { items: rows(o), withBill: false });

describe("库存里删一单", () => {
  it("信里读错建出来的、还没有包裹的单：能删，库存里没了；恢复后回来", async () => {
    const o = await make("DEMO-D-1", { items: [{ name: "DEMO 读错的名字", quantity: 1 }] });
    expect(await units("DEMO-D-1")).toHaveLength(1);
    expect(await look(o)).toEqual({ orders: 1, pieces: 1, fees: [] });
    const r = await del(o);
    expect(r.json.deleted).toHaveLength(1);
    expect(await units("DEMO-D-1")).toHaveLength(0);
    await call(db, "POST", "/api/trash/restore", { ids: r.json.deleted.map((e: any) => e.id) });
    expect(await units("DEMO-D-1")).toHaveLength(1);
  });

  it("一单两个包裹、一共 5 件：先说清楚是 5 件，删了一件不剩，恢复后 5 件都在", async () => {
    const o = await make("DEMO-D-2", { parcels: [{ trackingNo: "DEMOD2A", items: [{ name: "DEMO 杯", quantity: 3 }] }, { trackingNo: "DEMOD2B", items: [{ name: "DEMO 灯", quantity: 2 }] }] });
    expect(await units("DEMO-D-2")).toHaveLength(5);
    expect(await look(o)).toMatchObject({ orders: 1, pieces: 5 });
    const r = await del(o);
    expect(await units("DEMO-D-2")).toHaveLength(0);
    await call(db, "POST", "/api/trash/restore", { ids: r.json.deleted.map((e: any) => e.id) });
    const back = (await units("DEMO-D-2")).map((u) => u.name);
    expect(["DEMO 杯", "DEMO 灯"].map((name) => back.filter((x) => x === name).length)).toEqual([3, 2]);
  });

  it("同一样读重了的几行：说的件数和库存一样", async () => {
    const o = await make("DEMO-D-4", { items: [{ name: "DEMO 杯", quantity: 2 }, { name: "DEMO 杯", quantity: 1 }, { name: "DEMO 灯", quantity: 1 }] });
    expect(await units("DEMO-D-4")).toHaveLength(3);
    expect(await look(o)).toEqual({ orders: 1, pieces: 3, fees: [] });
  });

  it("帮手：删不了，也看不到要删掉什么", async () => {
    const o = await make("DEMO-D-5", { items: [{ name: "DEMO 杯", quantity: 1 }] });
    await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
      expect((await call(db, "POST", "/api/shipments/delete/preview", { items: rows(o) })).status).toBe(403);
      expect((await del(o)).status).toBe(403);
    });
    expect(await units("DEMO-D-5")).toHaveLength(1);
  });

  it("页面上：老板每行有「删除」，帮手没有", async () => {
    await make("DEMO-D-6", { items: [{ name: "DEMO 杯", quantity: 1 }] });
    const page = (await call(db, "GET", "/api/stock?status=all&q=DEMO-D-6")).json;
    expect(page.units).toHaveLength(1);
    const q = new QueryClient();
    q.setQueryData(stockKey({ status: "instock", q: "", size: 50 }), page);
    const show = (el: ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client: q }, el));
    const props = { apiOnline: true, notify: () => {}, shipments: [], onDelete: async () => true };
    expect(show(createElement(OwnerStockPage, props))).toContain('aria-label="删除 DEMO 杯"');
    const helper = show(createElement(StockPage, { ...props, full: false }));
    expect(helper).toContain("DEMO 杯");
    expect(helper).not.toContain("删除");
  });

  it("有一件上架了：不删，说清楚先做什么，一件都没少", async () => {
    const o = await make("DEMO-D-3", { items: [{ name: "DEMO 杯", quantity: 2 }], package: { trackingNo: "DEMOD3" } });
    const [u] = await units("DEMO-D-3");
    expect((await call(db, "POST", "/api/stock/list", { unitIds: [u.id], price: "50" })).status).toBeLessThan(300);
    const r = await del(o);
    expect(r.status).toBe(409);
    expect(r.json.message).toContain("下架");
    expect(await units("DEMO-D-3")).toHaveLength(2);
  });
});
