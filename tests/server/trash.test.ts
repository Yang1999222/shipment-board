/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.31.0 删除运单 · 最近删除：软删除整份存下、撤销 / 恢复原样放回、账单保留与否、永久删除、到期清理、备份。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { deletedShipments, events, mediaImages, packageForwarding, tasks } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { purgeExpiredTrash } from "../../server/services/trash.ts";
import { call } from "./googleFake.ts";

describe("删除运单 · 最近删除", () => {
  let db: AppDb;
  let client: PGlite;
  beforeAll(async () => {
    process.env.FX_REFRESH = "0";
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client?.close();
  });

  let seq = 0;
  async function makeOrder(name: string, amount: string, tracking: string | null) {
    seq += 1;
    const r = await call(db, "POST", "/api/orders", {
      platform: "Demo Shop",
      orderNo: `DEMO-ORD-${String(seq).padStart(4, "0")}`,
      orderedAt: "2026-11-02T08:00:00.000Z",
      currency: "CNY",
      amount,
      items: [{ name, quantity: 1 }],
      ...(tracking ? { package: { carrier: "Demo Express", trackingNo: tracking } } : {}),
    });
    expect(r.status).toBe(201);
    return r.json.order as any;
  }
  const orderIds = async () => ((await call(db, "GET", "/api/orders")).json.orders as any[]).map((o) => o.id);
  const trash = async () => (await call(db, "GET", "/api/trash")).json;
  const del = (items: any[], withBill = false) => call(db, "POST", "/api/shipments/delete", { items, withBill });
  const bill = async () => (await call(db, "GET", "/api/bill?year=2026")).json;

  it("删掉只有一个包裹的订单：订单、轨迹、待办、图片、转运信息都移走；账单保留并标已删除", async () => {
    const o = await makeOrder("Acme 降噪耳机", "1299", "DEMO-INT-9104");
    const pkgId = o.packages[0].id;
    await db.insert(events).values({ objectType: "package", objectId: pkgId, occurredAt: new Date(), summary: "已揽收", fingerprint: "f1" });
    await db.insert(tasks).values({ type: "follow_up", title: "催一下", objectType: "package", objectId: pkgId });
    await db.insert(packageForwarding).values({ packageId: pkgId, forwarder: "myus", warehouse: "美国仓" });
    await db.insert(mediaImages).values({ orderId: o.id, kind: "product", isMain: true, mimeType: "image/png", byteSize: 4, data: Buffer.from("demo"), thumb: Buffer.from("dm") });

    const r = await del([{ orderId: o.id, packageId: pkgId, stageLabel: "国内派送" }]);
    expect(r.status).toBe(200);
    expect(r.json.deleted).toHaveLength(1);
    expect(r.json.deleted[0]).toMatchObject({ title: "Acme 降噪耳机", trackingNo: "DEMO-INT-9104", stageBefore: "国内派送", orderDeleted: true, keepBill: true, daysLeft: 30 });
    expect(await orderIds()).not.toContain(o.id);
    expect(await db.select().from(tasks).where(eq(tasks.objectId, pkgId))).toHaveLength(0);
    expect(await db.select().from(mediaImages).where(eq(mediaImages.orderId, o.id))).toHaveLength(0);

    const t = await trash();
    expect(t.items.map((i: any) => i.title)).toEqual(["Acme 降噪耳机"]);
    const b = await bill();
    const row = b.orders.find((x: any) => x.id === o.id);
    expect(row).toMatchObject({ deleted: true, title: "Acme 降噪耳机", amount: "1299.0000" });
    expect(b.total.cny).toBe("1299");
  });

  it("恢复：原样放回（同一 id、轨迹、待办、图片、转运信息），账单不再重复", async () => {
    const t = await trash();
    const r = await call(db, "POST", "/api/trash/restore", { ids: [t.items[0].id] });
    expect(r.json.failed).toEqual([]);
    expect(r.json.restored).toHaveLength(1);
    const { orderId, packageId } = t.items[0];
    expect(await orderIds()).toContain(orderId);
    const order = (await call(db, "GET", `/api/orders/${orderId}`)).json.order;
    expect(order.packages.map((p: any) => p.id)).toEqual([packageId]);
    expect(order.items[0].name).toBe("Acme 降噪耳机");
    expect(await db.select().from(events).where(eq(events.objectId, packageId))).toHaveLength(1);
    expect(await db.select().from(tasks).where(eq(tasks.objectId, packageId))).toHaveLength(1);
    expect(await db.select().from(packageForwarding).where(eq(packageForwarding.packageId, packageId))).toHaveLength(1);
    const [img] = await db.select().from(mediaImages).where(eq(mediaImages.orderId, orderId));
    expect(Buffer.from(img!.data).toString()).toBe("demo");
    expect((await trash()).items).toEqual([]);
    const b = await bill();
    expect(b.orders.filter((x: any) => x.id === orderId)).toHaveLength(1);
    expect(b.orders.find((x: any) => x.id === orderId).deleted).toBeUndefined();
  });

  it("勾选同时删除账单：账单不再计入；恢复后回来", async () => {
    const o = await makeOrder("Demo 滤网", "200", "DEMO-INT-1047");
    const before = (await bill()).total.cny;
    const r = await del([{ orderId: o.id, packageId: o.packages[0].id }], true);
    expect(r.json.deleted[0]).toMatchObject({ orderDeleted: true, keepBill: false, stageBefore: expect.any(String) });
    const b = await bill();
    expect(b.orders.find((x: any) => x.id === o.id)).toBeUndefined();
    expect(Number(b.total.cny)).toBe(Number(before) - 200);
    await call(db, "POST", "/api/trash/restore", { ids: [r.json.deleted[0].id] });
    expect((await bill()).total.cny).toBe(before);
  });

  it("订单有两个包裹：删一个只删包裹；两个都删后只恢复先删的那个，订单自动一起回来", async () => {
    const o = await makeOrder("Demo 手柄", "300", "DEMO-JP-2275");
    const p2 = await call(db, "POST", `/api/orders/${o.id}/packages`, { carrier: "Demo Express", trackingNo: "DEMO-JP-3308" });
    expect(p2.status).toBe(201);
    const second = p2.json.package.id;
    const first = o.packages[0].id;
    const a = await del([{ orderId: o.id, packageId: first }]);
    expect(a.json.deleted[0]).toMatchObject({ orderDeleted: false, trackingNo: "DEMO-JP-2275" });
    const now = (await call(db, "GET", `/api/orders/${o.id}`)).json.order;
    expect(now.packages.map((p: any) => p.id)).toEqual([second]);
    const b = await del([{ orderId: o.id, packageId: second }]);
    expect(b.json.deleted[0]).toMatchObject({ orderDeleted: true });
    expect(await orderIds()).not.toContain(o.id);

    const r = await call(db, "POST", "/api/trash/restore", { ids: [a.json.deleted[0].id] });
    expect(r.json.failed).toEqual([]);
    expect(r.json.restored).toHaveLength(2);
    const back = (await call(db, "GET", `/api/orders/${o.id}`)).json.order;
    expect(back.packages.map((p: any) => p.id).sort()).toEqual([first, second].sort());
  });

  it("没有包裹的订单卡片也能删；不存在的记在 missing", async () => {
    const o = await makeOrder("Demo 数据线", "30", null);
    const r = await del([{ orderId: o.id }, { orderId: "00000000-0000-4000-8000-000000000000", packageId: null }]);
    expect(r.json.deleted).toHaveLength(1);
    expect(r.json.missing).toHaveLength(1);
    expect(r.json.deleted[0]).toMatchObject({ packageId: null, orderDeleted: true, stageBefore: "待发货" });
  });

  it("参数不对返回 400", async () => {
    expect((await del([])).status).toBe(400);
    expect((await del([{ orderId: "x" }])).status).toBe(400);
    expect((await call(db, "POST", "/api/trash/purge", {})).status).toBe(400);
  });

  it("恢复冲突：之后又录入了同一订单就不恢复，说明原因", async () => {
    const o = await makeOrder("Demo 键盘", "500", "DEMO-JP-9001");
    const r = await del([{ orderId: o.id, packageId: o.packages[0].id }]);
    // 同一平台 + 订单号再录一次（合并键相同）
    const again = await call(db, "POST", "/api/orders", { platform: "Demo Shop", orderNo: o.orderNo, currency: "CNY", amount: "500", items: [{ name: "Demo 键盘" }] });
    expect(again.status).toBe(201);
    const back = await call(db, "POST", "/api/trash/restore", { ids: [r.json.deleted[0].id] });
    expect(back.json.restored).toEqual([]);
    expect(back.json.failed[0].reason).toMatch(/同一订单/);
    expect((await trash()).items.some((i: any) => i.id === r.json.deleted[0].id)).toBe(true);
  });

  it("永久删除：账单保留的留空壳给账单；清空全部；到期自动清理", async () => {
    const o = await makeOrder("Demo 旧款数据线", "88", "DEMO-US-3310");
    const r = await del([{ orderId: o.id, packageId: o.packages[0].id }]);
    const id = r.json.deleted[0].id;
    const p = await call(db, "POST", "/api/trash/purge", { ids: [id] });
    expect(p.json.purged).toBe(1);
    expect((await trash()).items.some((i: any) => i.id === id)).toBe(false);
    const [shell] = await db.select().from(deletedShipments).where(eq(deletedShipments.id, id));
    expect(shell).toMatchObject({ state: "purged", payload: null });
    expect((await bill()).orders.find((x: any) => x.id === o.id)).toMatchObject({ deleted: true });

    // 到期
    const e = await makeOrder("Demo 测试单", "1", "DEMO-TEST-0001");
    const er = await del([{ orderId: e.id, packageId: e.packages[0].id }], true);
    await db.update(deletedShipments).set({ purgeAt: new Date(Date.now() - 1000) }).where(eq(deletedShipments.id, er.json.deleted[0].id));
    expect((await purgeExpiredTrash(db)).purged).toBe(1);
    expect(await db.select().from(deletedShipments).where(eq(deletedShipments.id, er.json.deleted[0].id))).toHaveLength(0);

    const left = (await trash()).items.length;
    expect(left).toBeGreaterThan(0);
    const all = await call(db, "POST", "/api/trash/purge", { all: true });
    expect(all.json.purged).toBe(left);
    expect((await trash()).items).toEqual([]);
  });

  it("备份带上最近删除", async () => {
    const o = await makeOrder("Demo 备份单", "10", "DEMO-BK-0001");
    await del([{ orderId: o.id, packageId: o.packages[0].id }]);
    const dump = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    expect(dump.deletedShipments.some((r: any) => r.title === "Demo 备份单")).toBe(true);
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, dump);
    const back = await call(mem.db, "GET", "/api/trash");
    const entry = back.json.items.find((i: any) => i.title === "Demo 备份单");
    expect(entry).toBeTruthy();
    const r = await call(mem.db, "POST", "/api/trash/restore", { ids: [entry.id] });
    expect(r.json.failed).toEqual([]);
    await mem.client.close();
  });
});
