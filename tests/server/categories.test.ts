/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.47.0 货物分类两级树：建 / 改 / 删 / 合并 / 排序、手动和自动归类、订单列表带 categoryId、备份、最近删除。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { CATEGORY_TOP_MAX } from "../../src/domain/categories.ts";
import { call } from "./googleFake.ts";

describe("货物分类", () => {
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
      orderNo: `DEMO-CAT-${seq}`,
      items: [{ name, quantity: 1 }],
      package: { carrier: "Demo Express", trackingNo: `DEMO-CAT-${seq}` },
    });
    expect(r.status).toBe(201);
    return r.json.order as any;
  }
  const list = async () => (await call(db, "GET", "/api/categories")).json as { categories: any[]; uncategorized: number; total: number };
  const catOf = async (orderId: string) => {
    const all = (await call(db, "GET", "/api/orders?view=board")).json.orders as any[];
    return all.find((o) => o.id === orderId)?.categoryId ?? null;
  };
  const byName = async (name: string) => (await list()).categories.find((c) => c.name === name);

  it("presets add a tree and classify existing orders by keyword", async () => {
    const buds = await makeOrder("Acme 无线耳机 Pro");
    const odd = await makeOrder("Demo 神秘物品");
    // 先看：不写库，个数和真加的一样
    const pre = await call(db, "GET", "/api/categories/presets");
    expect(pre.status).toBe(200);
    expect(pre.json).toMatchObject({ classified: 1, left: 1, keywords: 0, skipped: 0 });
    expect(pre.json.tops.find((t: any) => t.name === "数码电子")).toMatchObject({ isNew: true, orders: 1 });
    expect((await list()).categories).toEqual([]);
    expect(await catOf(buds.id)).toBeNull();
    const r = await call(db, "POST", "/api/categories/presets");
    expect(r.status).toBe(200);
    expect(r.json.added).toBe(pre.json.added);
    expect(r.json.added).toBeGreaterThan(10);
    expect(r.json.classified).toBe(1);
    const audio = await byName("耳机音频");
    const digital = await byName("数码电子");
    expect(audio.parentId).toBe(digital.id);
    expect(audio.color).toBe(digital.color);
    expect(await catOf(buds.id)).toBe(audio.id);
    expect(await catOf(odd.id)).toBeNull();
    const v = await list();
    expect(digital.count).toBe(1);
    expect(v.uncategorized).toBe(v.total - 1);
    // 再加一次不重复
    expect((await call(db, "POST", "/api/categories/presets")).json.added).toBe(0);
  });

  it("new orders are classified on creation; a manual choice (even 未分类) sticks", async () => {
    const o = await makeOrder("Acme 充电宝 10000mAh");
    const phone = await byName("手机配件");
    expect(await catOf(o.id)).toBe(phone.id);
    const toys = await byName("游戏");
    expect((await call(db, "PUT", `/api/orders/${o.id}/category`, { categoryId: toys.id })).json).toEqual({ ok: true, changed: 1 });
    expect(await catOf(o.id)).toBe(toys.id);
    expect((await call(db, "PUT", `/api/orders/${o.id}/category`, { categoryId: null })).status).toBe(200);
    await call(db, "POST", "/api/categories/auto-apply");
    expect(await catOf(o.id)).toBeNull();
    // 一级不能直接归
    const top = await byName("玩具");
    expect((await call(db, "PUT", `/api/orders/${o.id}/category`, { categoryId: top.id })).status).toBe(400);
  });

  it("fills in missing preset keywords only when asked, and never touches a manual choice", async () => {
    const audio = await byName("耳机音频");
    await call(db, "PUT", `/api/categories/${audio.id}`, { keywords: ["我的词"], auto: true });
    const o = await makeOrder("Demo Kopfhörer Schwarz");
    const fixed = await makeOrder("Demo Lautsprecher");
    const watch = await byName("智能穿戴");
    await call(db, "PUT", `/api/orders/${fixed.id}/category`, { categoryId: watch.id });
    expect(await catOf(o.id)).toBeNull();
    expect((await call(db, "POST", "/api/categories/presets", {})).json).toMatchObject({ added: 0, keywords: 0, classified: 0 });
    expect((await byName("耳机音频")).keywords).toEqual(["我的词"]);
    const pre = (await call(db, "GET", "/api/categories/presets?keywords=1")).json;
    expect(pre).toMatchObject({ added: 0, classified: 1 });
    expect(pre.tops.map((t: any) => t.name)).toEqual(["数码电子"]);
    expect((await call(db, "POST", "/api/categories/presets", { keywords: true })).json).toMatchObject({ keywords: pre.keywords, classified: 1 });
    expect((await byName("耳机音频")).keywords[0]).toBe("我的词");
    expect(await catOf(o.id)).toBe(audio.id);
    expect(await catOf(fixed.id)).toBe(watch.id);
  });

  it("validates names, layers and the 8 top-level limit", async () => {
    expect((await call(db, "POST", "/api/categories", { name: "未分类" })).status).toBe(400);
    expect((await call(db, "POST", "/api/categories", { name: "数码电子" })).status).toBe(409);
    const audio = await byName("耳机音频");
    expect((await call(db, "POST", "/api/categories", { name: "第三层", parentId: audio.id })).status).toBe(400);
    // 同名的二级放在不同一级下面可以
    const home = await byName("家居");
    expect((await call(db, "POST", "/api/categories", { name: "耳机音频", parentId: home.id })).status).toBe(201);
    const tops = (await list()).categories.filter((c) => !c.parentId).length;
    for (let i = tops; i < CATEGORY_TOP_MAX; i++) expect((await call(db, "POST", "/api/categories", { name: `Demo 一级 ${i}` })).status).toBe(201);
    const over = await call(db, "POST", "/api/categories", { name: "Demo 太多" });
    expect(over.status).toBe(400);
    expect(over.json.code).toBe("too_many");
    // 二级不能单独换颜色
    expect((await call(db, "PUT", `/api/categories/${audio.id}`, { color: "red" })).status).toBe(400);
  });

  it("keywords on a new sub-category classify matching orders right away", async () => {
    const o = await makeOrder("Demo 手冲挂耳 1kg");
    expect(await catOf(o.id)).toBeNull();
    const top = await byName("Demo 一级 7");
    const r = await call(db, "POST", "/api/categories", { name: "咖啡", parentId: top.id, keywords: "挂耳, coffee" });
    expect(r.status).toBe(201);
    expect(r.json.classified).toBe(1);
    expect(r.json.category.keywords).toEqual(["挂耳", "coffee"]);
    expect(await catOf(o.id)).toBe(r.json.category.id);
  });

  it("delete needs a destination when orders are inside, and a top level must be empty", async () => {
    const coffee = await byName("咖啡");
    const top = await byName("Demo 一级 7");
    expect((await call(db, "DELETE", `/api/categories/${top.id}`)).json.code).toBe("has_children");
    const d1 = await call(db, "DELETE", `/api/categories/${coffee.id}`);
    expect(d1.status).toBe(409);
    expect(d1.json).toMatchObject({ code: "has_orders", count: 1 });
    expect((await call(db, "DELETE", `/api/categories/${coffee.id}`, { moveTo: top.id })).status).toBe(400);
    const kitchen = await byName("厨房用品");
    expect((await call(db, "DELETE", `/api/categories/${coffee.id}`, { moveTo: kitchen.id })).json).toEqual({ ok: true, moved: 1 });
    expect((await byName("厨房用品")).count).toBe(1);
    expect((await call(db, "DELETE", `/api/categories/${top.id}`)).json).toEqual({ ok: true, moved: 0 });
  });

  it("merges sub into sub (orders + keywords) and top into top (same-name subs merge)", async () => {
    const kitchen = await byName("厨房用品");
    const storage = await byName("家居收纳");
    const m = await call(db, "POST", `/api/categories/${kitchen.id}/merge`, { into: storage.id });
    expect(m.json).toEqual({ ok: true, moved: 1 });
    const after = await byName("家居收纳");
    expect(after.count).toBe(1);
    expect(after.keywords).toEqual(expect.arrayContaining(["收纳", "mug"]));
    expect(await byName("厨房用品")).toBeUndefined();

    const home = await byName("家居");
    const digital = await byName("数码电子");
    const audioBefore = await byName("耳机音频");
    expect((await call(db, "POST", `/api/categories/${home.id}/merge`, { into: audioBefore.id })).status).toBe(400);
    const r = await call(db, "POST", `/api/categories/${home.id}/merge`, { into: digital.id });
    expect(r.status).toBe(200);
    const v = await list();
    expect(v.categories.find((c) => c.name === "家居")).toBeUndefined();
    expect(v.categories.filter((c) => c.name === "耳机音频")).toHaveLength(1);
    expect(v.categories.find((c) => c.name === "家居收纳").parentId).toBe(digital.id);
  });

  it("reorders a layer and bulk-applies", async () => {
    const tops = (await list()).categories.filter((c) => !c.parentId).map((c) => c.id);
    const rev = [...tops].reverse();
    expect((await call(db, "POST", "/api/categories/reorder", { parentId: null, ids: rev.slice(1) })).status).toBe(400);
    expect((await call(db, "POST", "/api/categories/reorder", { parentId: null, ids: rev })).status).toBe(200);
    expect((await list()).categories.filter((c) => !c.parentId).map((c) => c.id)).toEqual(rev);

    const a = await makeOrder("Demo 杂物 A");
    const b = await makeOrder("Demo 杂物 B");
    const watch = await byName("智能穿戴");
    expect((await call(db, "POST", "/api/categories/apply", { orderIds: [a.id, b.id], categoryId: watch.id })).json).toEqual({ ok: true, changed: 2 });
    expect(await catOf(b.id)).toBe(watch.id);
  });

  it("goes into the backup", async () => {
    const dump = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    expect(dump.categories.length).toBeGreaterThan(5);
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, dump);
    const back = (await call(mem.db, "GET", "/api/categories")).json;
    const mine = await list();
    expect(back.categories.map((c: any) => [c.name, c.parentId, c.count])).toEqual(mine.categories.map((c) => [c.name, c.parentId, c.count]));
    expect(back.uncategorized).toBe(mine.uncategorized);
    await mem.client.close();
  });

  it("还等着归类的个数：已取消的、人设成未分类的不算，预览里「还剩几单」也一样", async () => {
    const before = (await list()).uncategorized;
    const a = await makeOrder("Acme 认不出的甲");
    const b = await makeOrder("Acme 认不出的乙");
    expect((await list()).uncategorized).toBe(before + 2);
    await call(db, "POST", "/api/categories/apply", { orderIds: [a.id], categoryId: null });
    await call(db, "POST", `/api/orders/${b.id}/cancel`, {});
    expect((await list()).uncategorized).toBe(before);
    const pre = (await call(db, "GET", "/api/categories/presets")).json;
    expect(pre.left).toBe(before - pre.classified);
  });

  it("comes back with the order after delete + restore (to 未分类 if the category was deleted meanwhile)", async () => {
    const o = await makeOrder("Acme 运动手环 恢复");
    const watch = await byName("智能穿戴");
    expect(await catOf(o.id)).toBe(watch.id);
    const del = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.packages[0].id }] });
    expect(del.status).toBe(200);
    const entry = (await call(db, "GET", "/api/trash")).json.items.find((i: any) => i.title === "Acme 运动手环 恢复");
    expect((await call(db, "POST", "/api/trash/restore", { ids: [entry.id] })).json.failed).toEqual([]);
    expect(await catOf(o.id)).toBe(watch.id);

    const o2 = await makeOrder("Acme 智能手表 恢复");
    await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: o2.id, packageId: o2.packages[0].id }] });
    const games = await byName("游戏");
    expect((await call(db, "DELETE", `/api/categories/${watch.id}`, { moveTo: games.id })).status).toBe(200);
    const e2 = (await call(db, "GET", "/api/trash")).json.items.find((i: any) => i.title === "Acme 智能手表 恢复");
    expect((await call(db, "POST", "/api/trash/restore", { ids: [e2.id] })).json.failed).toEqual([]);
    expect(await catOf(o2.id)).toBeNull();
  });
});
