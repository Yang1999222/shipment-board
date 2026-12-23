/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.14.0 批量表格导入：按订单号合单、多包裹 + 分配、转运商、重复进核实队列、坏行。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { reviewItems } from "../../server/db/schema.ts";
import { call } from "./googleFake.ts";

describe("POST /api/import/table", () => {
  let db: AppDb;
  let client: PGlite;
  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client?.close();
  });

  const rows = [
    { row: 2, orderNo: "DEMO-PO-1", platform: "美国亚马逊", name: "Acme 手环", quantity: 1, unitPrice: "12", currency: "USD", trackingNo: "DEMO-INT-6083", forwarder: "MyUS", warehouse: "美国仓", orderedAt: "2026-11-28" },
    { row: 3, orderNo: "DEMO-PO-1", platform: "美国亚马逊", name: "Acme 表带", quantity: 2, amount: "6", currency: "USD", trackingNo: "DEMO-INT-6084" },
    { row: 4, orderNo: "DEMO-PO-2", platform: "日本亚马逊", name: "Acme 耳机", quantity: 1, amount: "11000", currency: "JPY", trackingNo: "DEMO-INT-4912", forwarder: "Buy&Ship · 日本仓" },
    { row: 5, name: "", quantity: 1 },
    { row: 6, name: "没有订单号的一行", quantity: 3, unitPrice: "x" },
    { row: 7, name: "没有订单号也能建", quantity: 1 },
  ];

  it("creates orders, items, packages, forwarders and allocations", async () => {
    const r = await call(db, "POST", "/api/import/table", { fileName: "demo.csv", rows });
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.json.results.map((x: any) => [x.row, x]));
    expect(by[2].status).toBe("created");
    expect(by[3].orderId).toBe(by[2].orderId);
    expect(by[2].packageId).not.toBe(by[3].packageId);
    expect(by[2].orderItemId).toBeTruthy();
    expect(by[5]).toMatchObject({ status: "error", message: "缺商品名" });
    expect(by[6]).toMatchObject({ status: "error", message: "单价不是数字" });
    expect(by[7].status).toBe("created");
    expect(by[7].packageId).toBeUndefined();

    const order = (await call(db, "GET", `/api/orders/${by[2].orderId}`)).json.order;
    expect(order).toMatchObject({ orderNo: "DEMO-PO-1", platform: "Amazon.com", currency: "USD" });
    expect(Number(order.amount)).toBe(18);
    expect(order.items.map((i: any) => [i.name, i.quantity, Number(i.unitPrice)])).toEqual(
      expect.arrayContaining([
        ["Acme 手环", 1, 12],
        ["Acme 表带", 2, 3],
      ]),
    );
    expect(order.packages.map((p: any) => p.trackingNo).sort()).toEqual(["DEMO-INT-6083", "DEMO-INT-6084"]);
    const alloc = (await call(db, "GET", `/api/orders/${by[2].orderId}/allocations`)).json.allocations;
    expect(alloc.find((a: any) => a.orderItemId === by[3].orderItemId).packageId).toBe(by[3].packageId);

    const fwd = (await call(db, "GET", "/api/forwarding")).json.packages;
    expect(fwd[by[2].packageId]).toMatchObject({ forwarder: "myus", warehouse: "美国仓" });
    expect(fwd[by[4].packageId].forwarder).toBe("buyandship");
  });

  it("does not touch an order that is already there; it goes to the review queue", async () => {
    const before = (await db.select().from(reviewItems)).length;
    const r = await call(db, "POST", "/api/import/table", { rows: rows.slice(0, 2) });
    expect(r.json.results.map((x: any) => x.status)).toEqual(["duplicate", "duplicate"]);
    expect(r.json.results[0].orderId).toBeTruthy();
    expect((await db.select().from(reviewItems)).length).toBe(before + 1);
  });

  it("rejects empty, oversized and mixed-currency input", async () => {
    expect((await call(db, "POST", "/api/import/table", { rows: [] })).status).toBe(400);
    expect((await call(db, "POST", "/api/import/table", { rows: Array.from({ length: 1001 }, (_, i) => ({ name: `x${i}` })) })).status).toBe(400);
    const mixed = await call(db, "POST", "/api/import/table", {
      rows: [
        { row: 2, orderNo: "DEMO-PO-9", name: "a", unitPrice: "1", currency: "USD" },
        { row: 3, orderNo: "DEMO-PO-9", name: "b", unitPrice: "1", currency: "JPY" },
      ],
    });
    expect(mixed.json.results.every((x: any) => x.status === "error" && /币种/.test(x.message))).toBe(true);
  });
});
