/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.16.0 我的转运 · 添加包裹：只要单号、已在追踪、关联已有订单、转运商 / 仓库、坏输入。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { call } from "./googleFake.ts";

describe("POST /api/forwarding/add-package", () => {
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

  const add = (body: Record<string, unknown>) => call(db, "POST", "/api/forwarding/add-package", body);
  const fwdOf = async (packageId: string) => (await call(db, "GET", "/api/forwarding")).json.packages[packageId];

  it("只填单号就能建：新订单、平台「本地录入」、没有商品行、转运商交给自动识别", async () => {
    const r = await add({ trackingNo: " demo-int-6083 " });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ ok: true, linked: false, orderItemId: null });
    const order = (await call(db, "GET", `/api/orders/${r.json.orderId}`)).json.order;
    expect(order.platform).toBe("本地录入");
    expect(order.items).toHaveLength(0);
    expect(order.packages.map((p: any) => p.trackingNo)).toEqual(["DEMO-INT-6083"]);
    expect(await fwdOf(r.json.packageId)).toBeUndefined();
  });

  it("再加同一个单号：409「已在追踪中」，指向已有包裹", async () => {
    const first = await add({ trackingNo: "DEMO-INT-7001", productName: "Acme 手环" });
    const again = await add({ trackingNo: "demo-int-7001" });
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "exists", packageId: first.json.packageId, orderId: first.json.orderId });
  });

  it("填了商品名、来源、转运商和仓库", async () => {
    const r = await add({ trackingNo: "DEMO-JP-3308", productName: "Acme 键盘", platform: "日本亚马逊", forwarder: "buyandship", warehouse: "日本仓" });
    expect(r.status).toBe(201);
    expect(r.json.orderItemId).toBeTruthy();
    const order = (await call(db, "GET", `/api/orders/${r.json.orderId}`)).json.order;
    expect(order.platform).toBe("Amazon.co.jp");
    expect(order.items.map((i: any) => [i.id, i.name])).toEqual([[r.json.orderItemId, "Acme 键盘"]]);
    expect(await fwdOf(r.json.packageId)).toMatchObject({ forwarder: "buyandship", how: "manual", warehouse: "日本仓" });
  });

  it("关联已有订单：包裹挂到那一单，不新建订单", async () => {
    const base = await call(db, "POST", "/api/orders", { platform: "美国亚马逊", orderNo: "DEMO-PO-17", items: [{ name: "Acme 笔", quantity: 1 }] });
    const orderId = base.json.order.id;
    const before = (await call(db, "GET", "/api/orders")).json.orders.length;
    const r = await add({ trackingNo: "DEMO-INT-9104", orderId, productName: "不会用到", forwarder: "myus" });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ orderId, linked: true, orderItemId: null });
    expect((await call(db, "GET", "/api/orders")).json.orders.length).toBe(before);
    const order = (await call(db, "GET", `/api/orders/${orderId}`)).json.order;
    expect(order.packages.map((p: any) => p.trackingNo)).toContain("DEMO-INT-9104");
    expect(order.items.map((i: any) => i.name)).toEqual(["Acme 笔"]);
  });

  it("坏输入", async () => {
    expect((await add({ trackingNo: "" })).json).toMatchObject({ code: "invalid_field", field: "trackingNo" });
    expect((await add({ trackingNo: "a b<script>" })).status).toBe(400);
    expect((await add({ trackingNo: "DEMO-X-1", forwarder: "dhl" })).json).toMatchObject({ field: "forwarder" });
    expect((await add({ trackingNo: "DEMO-X-2", productName: 3 })).json).toMatchObject({ field: "productName" });
    expect((await add({ trackingNo: "DEMO-X-3", orderId: "nope" })).status).toBe(404);
    expect((await add({ trackingNo: "DEMO-X-4", orderId: "3b2a8e4e-9221-4356-bd2b-7c94f72d5d7f" })).status).toBe(404);
  });
});
