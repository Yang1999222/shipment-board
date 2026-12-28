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

  it("几样商品：按填的先后各建一行，返回的编号一一对应，图挂到自己那一样", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString("base64");
    const image = (orderId: string, orderItemId: string, isMain: boolean) =>
      call(db, "POST", "/api/images", { orderId, orderItemId, isMain, kind: "product", fileName: "demo.png", data: png });
    const old = await add({ trackingNo: "DEMO-G-1", productName: "Acme 旧键盘" });
    const reuse = await image(old.json.orderId, old.json.orderItemId, true);
    expect(reuse.json.image.id).toBeTruthy();
    const names = ["Acme 水壶", "Acme 键盘", "Acme 挂钩"];
    const r = await add({ trackingNo: "DEMO-G-2", items: names.map((name, i) => ({ name, quantity: i + 1, ...(i === 1 ? { reuseImageId: reuse.json.image.id } : {}) })), savePreset: true });
    expect(r.status).toBe(201);
    expect(r.json.orderItemIds).toHaveLength(3);
    expect(r.json).toMatchObject({ orderItemId: r.json.orderItemIds[0], presetSaved: true });
    const order = (await call(db, "GET", `/api/orders/${r.json.orderId}`)).json.order;
    const byId = new Map(order.items.map((i: any) => [i.id, `${i.name} × ${i.quantity}`]));
    expect(r.json.orderItemIds.map((id: string) => byId.get(id))).toEqual(["Acme 水壶 × 1", "Acme 键盘 × 2", "Acme 挂钩 × 3"]);
    // 第 1 样两张：先传的是主图
    for (const main of [true, false]) expect((await image(r.json.orderId, r.json.orderItemIds[0], main)).status).toBe(200);
    const images = (await call(db, "GET", `/api/images?orderId=${r.json.orderId}`)).json.images;
    const count = (n: number) => images.filter((im: any) => im.orderItemId === r.json.orderItemIds[n]).map((im: any) => im.isMain);
    expect([count(0), count(1), count(2)]).toEqual([[true, false], [true], []]);
    const presets = (await call(db, "GET", "/api/product-presets")).json.presets.map((p: any) => p.name);
    expect(presets.slice(0, 3)).toEqual(names);
  });

  it("同一样写了两遍：合成一行、件数加起来，库存一件不少；返回的编号照旧一一对应，同一张图只放一张", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]).toString("base64");
    const old = await add({ trackingNo: "DEMO-G-4", productName: "Acme 旧杯子" });
    const reuseImageId = (await call(db, "POST", "/api/images", { orderId: old.json.orderId, orderItemId: old.json.orderItemId, isMain: true, kind: "product", fileName: "demo.png", data: png })).json.image.id;
    const r = await add({ trackingNo: "DEMO-G-5", items: [{ name: "Acme 杯子", quantity: 1, reuseImageId }, { name: "Acme 挂钩", quantity: 1 }, { name: " acme  杯子", quantity: 2, reuseImageId }] });
    expect(r.status).toBe(201);
    const order = (await call(db, "GET", `/api/orders/${r.json.orderId}`)).json.order;
    expect(order.items.map((i: any) => [i.name, i.quantity])).toEqual(expect.arrayContaining([["Acme 杯子", 3], ["Acme 挂钩", 1]]));
    expect(order.items).toHaveLength(2);
    const [a, b, c] = r.json.orderItemIds;
    expect([a === c, a === b]).toEqual([true, false]);
    expect(order.items.find((i: any) => i.id === b).name).toBe("Acme 挂钩");
    const units = (await call(db, "GET", `/api/stock?status=all&order=${r.json.orderId}`)).json.units;
    expect(units.map((u: any) => u.name).sort()).toEqual(["Acme 挂钩", "Acme 杯子", "Acme 杯子", "Acme 杯子"].sort());
    expect((await call(db, "GET", `/api/images?orderId=${r.json.orderId}`)).json.images).toHaveLength(1);
  });

  it("几样里有写不清的：一样都不存，说是第几样", async () => {
    const bad = async (items: unknown) => (await add({ trackingNo: "DEMO-G-3", items })).json;
    expect(await bad([{ name: "Acme 笔" }, { name: " " }])).toMatchObject({ field: "items", message: "第 2 样还没写名称" });
    expect(await bad([{ name: "Acme 笔", quantity: 1.5 }])).toMatchObject({ field: "items" });
    expect(await bad([{ name: "Acme 笔", quantity: 0 }])).toMatchObject({ field: "items" });
    expect(await bad("Acme 笔")).toMatchObject({ field: "items" });
    expect(await bad(Array.from({ length: 21 }, (_, i) => ({ name: `Acme ${i}` })))).toMatchObject({ field: "items" });
    expect((await add({ trackingNo: "DEMO-G-3" })).status).toBe(201);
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
