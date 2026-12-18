/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.37.0 标签与分类：建 / 改 / 排序 / 删、给订单打标签（单个、批量）、列表带 tagIds、备份、删除后恢复。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderTags } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { ORDER_TAG_MAX } from "../../src/domain/tags.ts";
import { call } from "./googleFake.ts";

describe("标签与分类", () => {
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
  async function makeOrder(name: string) {
    seq += 1;
    const r = await call(db, "POST", "/api/orders", {
      platform: "Demo Shop",
      orderNo: `DEMO-TAG-${seq}`,
      currency: "CNY",
      amount: "10",
      items: [{ name, quantity: 1 }],
      package: { carrier: "Demo Express", trackingNo: `DEMO-TAG-${seq}` },
    });
    expect(r.status).toBe(201);
    return r.json.order as any;
  }
  const tagList = async () => (await call(db, "GET", "/api/tags")).json.tags as any[];
  const boardOrder = async (id: string) =>
    ((await call(db, "GET", "/api/orders?view=board")).json.orders as any[]).find((o) => o.id === id);

  it("creates tags with clean names, refuses duplicates and bad input", async () => {
    const a = await call(db, "POST", "/api/tags", { name: "  礼物  " });
    expect(a.status).toBe(201);
    expect(a.json.tag).toMatchObject({ name: "礼物", count: 0 });
    expect(a.json.tag.color).not.toBe("slate");
    const b = await call(db, "POST", "/api/tags", { name: "ＡＣＭＥ 转卖", color: "blue" });
    expect(b.json.tag).toMatchObject({ name: "ACME 转卖", color: "blue" });
    expect((await call(db, "POST", "/api/tags", { name: "acme  转卖" })).status).toBe(409);
    expect((await call(db, "POST", "/api/tags", { name: "" })).status).toBe(400);
    expect((await call(db, "POST", "/api/tags", { name: "一".repeat(21) })).status).toBe(400);
    expect((await call(db, "POST", "/api/tags", { name: "<b>" })).status).toBe(400);
    expect((await call(db, "POST", "/api/tags", { name: "自用", color: "#ff0000" })).status).toBe(400);
    expect((await tagList()).map((t) => t.name)).toEqual(["礼物", "ACME 转卖"]);
  });

  it("auto colour avoids colours already in use", async () => {
    const used = new Set((await tagList()).map((t) => t.color));
    const c = (await call(db, "POST", "/api/tags", { name: "配色测试" })).json.tag;
    expect(used.has(c.color)).toBe(false);
    await call(db, "DELETE", `/api/tags/${c.id}`);
  });

  it("renames, recolours and reorders", async () => {
    const [gift, resale] = await tagList();
    const r = await call(db, "PUT", `/api/tags/${gift.id}`, { name: "送礼", color: "pink" });
    expect(r.json.tag).toMatchObject({ name: "送礼", color: "pink" });
    expect((await call(db, "PUT", `/api/tags/${gift.id}`, { name: "ACME 转卖" })).status).toBe(409);
    expect((await call(db, "PUT", `/api/tags/${gift.id}`, { name: "送礼" })).status).toBe(200);
    expect((await call(db, "PUT", "/api/tags/00000000-0000-0000-0000-000000000000", { name: "x" })).status).toBe(404);
    const o = await call(db, "POST", "/api/tags/reorder", { ids: [resale.id] });
    expect(o.json.tags.map((t: any) => t.name)).toEqual(["ACME 转卖", "送礼"]);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "tag.update"));
    expect(logs.some((l) => l.summary.includes("改名「礼物」→「送礼」"))).toBe(true);
  });

  it("tags an order; the board list and the order detail carry tagIds in tag order", async () => {
    const [resale, gift] = await tagList();
    const order = await makeOrder("Acme 降噪耳机");
    const r = await call(db, "PUT", `/api/orders/${order.id}/tags`, { tagIds: [gift.id, resale.id, gift.id] });
    expect(r.status).toBe(200);
    expect(r.json.tagIds).toEqual([resale.id, gift.id]);
    expect((await boardOrder(order.id)).tagIds).toEqual([resale.id, gift.id]);
    expect((await call(db, "GET", `/api/orders/${order.id}`)).json.order.tagIds).toEqual([resale.id, gift.id]);
    expect((await tagList()).map((t) => t.count)).toEqual([1, 1]);
    await call(db, "PUT", `/api/orders/${order.id}/tags`, { tagIds: [gift.id] });
    expect((await boardOrder(order.id)).tagIds).toEqual([gift.id]);
    expect((await call(db, "PUT", `/api/orders/${order.id}/tags`, { tagIds: ["00000000-0000-0000-0000-000000000000"] })).json.code).toBe("unknown_tag");
    expect((await call(db, "PUT", `/api/orders/${order.id}/tags`, { tagIds: Array.from({ length: ORDER_TAG_MAX + 1 }, (_, i) => `t${i}`) })).status).toBe(400);
    expect((await call(db, "PUT", "/api/orders/00000000-0000-0000-0000-000000000000/tags", { tagIds: [] })).status).toBe(404);
    expect((await call(db, "PUT", `/api/orders/${order.id}/tags`, { tagIds: "x" })).status).toBe(400);
  });

  it("applies or removes a tag on many orders at once", async () => {
    const [resale] = await tagList();
    const a = await makeOrder("Acme 键盘");
    const b = await makeOrder("Acme 鼠标");
    const r = await call(db, "POST", `/api/tags/${resale.id}/orders`, { orderIds: [a.id, b.id, a.id, "nope"], on: true });
    expect(r.json).toMatchObject({ ok: true, changed: 2, skipped: 0 });
    expect((await call(db, "POST", `/api/tags/${resale.id}/orders`, { orderIds: [a.id], on: true })).json.changed).toBe(0);
    expect((await boardOrder(b.id)).tagIds).toEqual([resale.id]);
    const off = await call(db, "POST", `/api/tags/${resale.id}/orders`, { orderIds: [b.id], on: false });
    expect(off.json.changed).toBe(1);
    expect((await boardOrder(b.id)).tagIds).toEqual([]);
    expect((await call(db, "POST", `/api/tags/${resale.id}/orders`, { orderIds: [] })).status).toBe(400);
  });

  it("deleting a tag takes it off every order", async () => {
    const tmp = (await call(db, "POST", "/api/tags", { name: "临时" })).json.tag;
    const o = await makeOrder("Acme 临时");
    await call(db, "PUT", `/api/orders/${o.id}/tags`, { tagIds: [tmp.id] });
    const d = await call(db, "DELETE", `/api/tags/${tmp.id}`);
    expect(d.json).toEqual({ ok: true, removedFrom: 1 });
    expect((await boardOrder(o.id)).tagIds).toEqual([]);
    expect((await call(db, "DELETE", `/api/tags/${tmp.id}`)).status).toBe(404);
  });

  it("goes into the backup", async () => {
    const dump = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    expect(dump.tags.map((t: any) => t.name).sort()).toEqual(["ACME 转卖", "送礼"]);
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, dump);
    const back = (await call(mem.db, "GET", "/api/tags")).json.tags;
    expect(back.map((t: any) => [t.name, t.count])).toEqual((await tagList()).map((t) => [t.name, t.count]));
    await mem.client.close();
  });

  it("comes back with the order after delete + restore (minus tags deleted meanwhile)", async () => {
    const keep = (await call(db, "POST", "/api/tags", { name: "保留" })).json.tag;
    const gone = (await call(db, "POST", "/api/tags", { name: "会删" })).json.tag;
    const o = await makeOrder("Acme 恢复");
    await call(db, "PUT", `/api/orders/${o.id}/tags`, { tagIds: [keep.id, gone.id] });
    const del = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.packages[0].id }] });
    expect(del.status).toBe(200);
    expect(await db.select().from(orderTags).where(eq(orderTags.orderId, o.id))).toHaveLength(0);
    await call(db, "DELETE", `/api/tags/${gone.id}`);
    const entry = (await call(db, "GET", "/api/trash")).json.items.find((i: any) => i.title === "Acme 恢复");
    const res = await call(db, "POST", "/api/trash/restore", { ids: [entry.id] });
    expect(res.json.failed).toEqual([]);
    expect((await boardOrder(o.id)).tagIds).toEqual([keep.id]);
  });
});
