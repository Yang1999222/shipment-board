/** 从最近删除恢复：几条之间谁等谁、包裹已经没了、看板上有同号的。单号、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, deletedShipments, mediaImages, orderItems, orderPackages, orders, packages, stockUnits } from "../../server/db/schema.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const [NO, NO2] = ["250-9500001-1000001", "250-9500002-1000002"];
const [RAW, HIDDEN] = [`订单编号 ${NO}`, `\u202b${NO}`];
const CUP = "DEMO 保温杯 480ml";
const [T1, T2] = ["JD9500000001", "JD9500000002"];

async function order(orderNo: string, trackingNo?: string) {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, status: "运输中" }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: CUP, quantity: 1 });
  if (trackingNo) await link(o!.id, (await db.insert(packages).values({ carrier: "京东", trackingNo, stage: "in_transit" }).returning())[0]!.id);
  return o!.id;
}
const link = (orderId: string, packageId: string) => db.insert(orderPackages).values({ orderId, packageId });
const boxOf = async (orderId: string) => (await db.select().from(orderPackages).where(eq(orderPackages.orderId, orderId))).map((l) => l.packageId);
const alive = async (...ids: string[]) => (await db.select().from(orders)).filter((o) => ids.includes(o.id)).length;
const all = () => db.select().from(deletedShipments);
const trash = async (...orderIds: string[]) => (await all()).filter((t) => orderIds.includes(t.orderId)).map((t) => t.id);
const post = async (path: string, body: object) => {
  const r = await call(db, "POST", path, body);
  expect(r.status, `${path} ${r.text.slice(0, 300)}`).toBe(200);
  return r.json;
};
const del = (orderId: string, packageId: string | null = null) => post("/api/shipments/delete", { items: [{ orderId, packageId }] });
const merge = (keepId: string, dropId: string, itemsFrom = keepId) => post("/api/orders/merge", { keepId, dropIds: [dropId], itemsFrom });
const restore = async (ids: string[]) => {
  const r = await post("/api/trash/restore", { ids });
  return { failed: (r.failed as { reason: string }[]).map((f) => f.reason), notes: (r.notes as { note: string }[]).map((x) => x.note) };
};
const DONE = { failed: [], notes: [] };

describe("两单共用一个包裹，先删甲、再删乙（没合并过）", () => {
  const pair = async () => {
    const [a, b] = [await order(NO, T1), await order(NO2)];
    const box = (await boxOf(a))[0]!;
    await link(b, box);
    await db.insert(mediaImages).values({ orderId: a, packageId: box, kind: "product", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") });
    for (const id of [a, b]) await del(id, box);
    return { a, b, box };
  };

  it("只恢复甲：不恢复，说清先恢复哪一单，甲还在最近删除里；照着做，两单都还挂着它", async () => {
    const { a, b, box } = await pair();
    expect((await restore(await trash(a))).failed).toEqual([expect.stringMatching(new RegExp(`跟着 「${CUP}」（${T1}） 一起删的.*先恢复那一单`))]);
    expect([await alive(a, b), (await all()).length]).toEqual([0, 2]);
    expect(await restore(await trash(b))).toEqual(DONE);
    expect(await restore(await trash(a))).toEqual(DONE);
    expect([await boxOf(a), await boxOf(b)]).toEqual([[box], [box]]);
  });

  it("一起勾上恢复：两单都还挂着它", async () => {
    const { a, b, box } = await pair();
    expect(await restore(await trash(a, b))).toEqual(DONE);
    expect([await boxOf(a), await boxOf(b)]).toEqual([[box], [box]]);
    expect(await db.select().from(mediaImages)).toMatchObject([{ orderId: a, packageId: box }]);
  });

  it("乙永久删除了，包裹真没了：甲能恢复，说一句没有挂上；图片留在订单上", async () => {
    const { a, b } = await pair();
    await post("/api/trash/purge", { ids: await trash(b) });
    expect(await restore(await trash(a))).toEqual({ failed: [], notes: ["包裹已经不在了，没有挂上"] });
    expect([await alive(a), await boxOf(a)]).toEqual([1, []]);
    expect(await db.select().from(mediaImages)).toMatchObject([{ orderId: a, packageId: null }]);
  });
});

describe("合并过的", () => {
  /** 甲合进乙，再把甲带来的包裹从乙上删掉 */
  const moved = async () => {
    const [a, b] = [await order(NO, T1), await order(RAW, T2)];
    const [mine, other] = [await boxOf(a), await boxOf(b)];
    await merge(b, a);
    await del(b, mine[0]);
    return { a, b, mine, other };
  };

  it("甲带来的包裹后来删了，两条一起勾上恢复：包裹回到甲，不是乙", async () => {
    const { a, b, mine, other } = await moved();
    expect(await restore(await trash(a, b))).toEqual(DONE);
    expect([await boxOf(a), await boxOf(b)]).toEqual([mine, other]);
  });

  it("先恢复包裹、再恢复甲：也对", async () => {
    const { a, b, mine, other } = await moved();
    expect(await restore(await trash(b))).toEqual(DONE);
    expect(await restore(await trash(a))).toEqual(DONE);
    expect([await boxOf(a), await boxOf(b)]).toEqual([mine, other]);
  });

  it("先只恢复甲：说一句包裹还在最近删除里；那个包裹以后恢复，挂回甲", async () => {
    const { a, b, mine, other } = await moved();
    expect(await restore(await trash(a))).toEqual({ failed: [], notes: [expect.stringMatching(new RegExp(`${T1}.*还在最近删除里`))] });
    expect([await boxOf(a), await boxOf(b)]).toEqual([[], other]);
    expect(await restore((await all()).map((t) => t.id))).toEqual(DONE);
    expect([await boxOf(a), await boxOf(b)]).toEqual([mine, other]);
  });

  it("合并时搬到乙的包裹上的费用，跟着那个包裹删了：只恢复甲不行，一起恢复费用回到甲的包裹", async () => {
    const [a, b] = [await order(NO, T1), await order(RAW, T1)];
    await link(b, (await db.insert(packages).values({ carrier: "京东", trackingNo: T2, stage: "in_transit" }).returning())[0]!.id);
    const mine = (await boxOf(a))[0]!;
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: mine, amount: "20", currency: "CNY", paidAt: new Date(Date.UTC(2026, 11, 2)) });
    await merge(b, a);
    const [cost] = await db.select().from(costEntries);
    expect(cost!.scopeId).not.toBe(mine);
    await del(b, cost!.scopeId);
    expect((await restore(await trash(a))).failed).toEqual([expect.stringMatching(/合并时搬走的东西.*先恢复那一单/)]);
    expect(await restore(await trash(a, b))).toEqual(DONE);
    expect(await db.select().from(costEntries)).toMatchObject([{ scopeId: mine }]);
  });

  it("乙合进甲，甲的两个包裹（一个取消、一个签收）都删了；先恢复取消的和乙，再恢复签收的：甲的状态和原来一样", async () => {
    const [a, b] = [await order(NO, T1), await order(RAW, "JD9500000003")];
    const got = (await db.insert(packages).values({ carrier: "京东", trackingNo: T2, stage: "delivered" }).returning())[0]!.id;
    const off = (await boxOf(a))[0]!;
    await link(a, got);
    await db.update(packages).set({ stage: "cancelled" }).where(eq(packages.id, off));
    await refreshOrderStatus(db, a);
    const status = async () => (await db.select().from(orders).where(eq(orders.id, a)))[0]!.status;
    const was = await status();
    await merge(a, b);
    for (const box of [got, off]) await del(a, box);
    const rowOf = async (box: string) => (await all()).filter((t) => t.packageId === box).map((t) => t.id);
    await restore([...(await rowOf(off)), ...(await trash(b))]);
    expect(await status()).not.toBe(was);
    await restore((await all()).map((t) => t.id));
    expect([(await boxOf(a)).sort(), await status()]).toEqual([[off, got].sort(), was]);
  });

  it("甲合进乙、乙又合进丙，商品都照合掉的：一起勾上恢复，三张都回来，商品都在；先恢复乙、再恢复甲也对", async () => {
    for (const together of [true, false]) {
      const nos = together ? [NO, RAW, HIDDEN] : [NO2, `订单编号 ${NO2}`, `\u202b${NO2}`];
      const [a, b, c] = [await order(nos[0]!), await order(nos[1]!), await order(nos[2]!)];
      const goods = async () => (await db.select().from(orderItems)).map((i) => `${i.orderId} ${i.id} ${i.quantity}`).sort();
      const was = await goods();
      await merge(b, a, a);
      await merge(c, b, b);
      for (const ids of together ? [await trash(a, b)] : [await trash(b), await trash(a)]) expect(await restore(ids)).toEqual(DONE);
      expect([await alive(a, b, c), await goods()]).toEqual([3, was]);
    }
  });

  it("一张合进下一张，连着三次，一起勾上恢复：四张都回来，不管点的先后", async () => {
    const four = [await order(NO), await order(RAW), await order(HIDDEN), await order(`Order # ${NO}`)];
    for (const i of [0, 1, 2]) await merge(four[i + 1]!, four[i]!, four[i === 0 ? 0 : i + 1]!);
    expect(await restore(await trash(...four))).toEqual(DONE);
    expect(await alive(...four)).toBe(4);
  });

  it("乙、丙先后合进甲；丙恢复了、又被手动删掉：可以单独永久删除丙，乙照样能恢复", async () => {
    const [a, b, c] = [await order(NO), await order(RAW), await order(HIDDEN)];
    await merge(a, b, b);
    await merge(a, c, c);
    expect((await call(db, "POST", "/api/trash/purge", { ids: await trash(c) })).status).toBe(409);
    expect(await restore(await trash(c))).toEqual(DONE);
    await del(c);
    await post("/api/trash/purge", { ids: await trash(c) });
    expect(await restore(await trash(b))).toEqual(DONE);
    expect(await alive(a, b, c)).toBe(2);
  });
});

describe("保留的单已经没了（退回旧版，在那边永久删除的）", () => {
  it.each(["乙", "甲"])("甲合进乙，件数照%s的；恢复甲：成功，自己的商品、件数都在，没有找不到主人的行；包裹没了会说", async (from) => {
    const [a, b] = [await order(NO, T1), await order(RAW, T1)];
    await db.update(orderItems).set({ quantity: 3 }).where(eq(orderItems.orderId, a));
    await db.insert(orderItems).values({ orderId: a, name: "DEMO 折叠台灯 暖光", quantity: 2 });
    await db.update(orderItems).set({ quantity: 2 }).where(eq(orderItems.orderId, b));
    await ensureStock(db);
    await merge(b, a, from === "甲" ? a : b);
    for (const box of await boxOf(b)) await del(b, box);
    await db.delete(deletedShipments).where(eq(deletedShipments.orderId, b));
    expect(await alive(b)).toBe(0);
    const { failed, notes } = await restore(await trash(a));
    expect(failed).toEqual([]);
    const items = await db.select().from(orderItems);
    expect(items.map((i) => [i.orderId, i.name, i.quantity]).sort()).toEqual([[a, CUP, 3], [a, "DEMO 折叠台灯 暖光", 2]].sort());
    await ensureStock(db);
    expect(await db.select().from(stockUnits)).toHaveLength(5);
    const links = await db.select().from(orderPackages);
    for (const p of await db.select().from(packages)) expect(links.map((l) => l.packageId), "没有单子要的包裹").toContain(p.id);
    const boxes = await boxOf(a);
    expect([boxes.length, notes.length].sort()).toEqual([0, 1]);
  });
});

describe("出意外时", () => {
  it("页面上只说没恢复成功，不带数据库原文；这一单还在最近删除里，好了能再恢复", async () => {
    const a = await order(NO, T1);
    await del(a, (await boxOf(a))[0]!);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await client.exec("alter table orders add constraint demo_stop check (order_no is null)");
    expect((await restore(await trash(a))).failed).toEqual(["没恢复成功，这一单原样留在最近删除里，可以再试一次"]);
    expect(said).toHaveBeenCalled();
    said.mockRestore();
    await client.exec("alter table orders drop constraint demo_stop");
    expect(await restore(await trash(a))).toEqual(DONE);
  });
});

describe("看板上已经有同号的", () => {
  /** 甲手动删掉；丙合进乙（乙的单号改成了和甲一样的写法），乙也删掉 */
  const three = async () => {
    const [a, b, c] = [await order(NO), await order(RAW), await order(HIDDEN)];
    await del(a);
    await merge(b, c);
    await del(b);
    return { a, b, c };
  };
  const keys = async () => new Map((await db.select().from(orders)).map((o) => [o.id, o.mergeKey]));

  it("三条一起勾上恢复：三张都回来，合并键和删之前一样", async () => {
    const { a, b, c } = await three();
    expect(await restore(await trash(a, b, c))).toEqual(DONE);
    expect(await keys()).toEqual(new Map([[a, `Amazon.co.jp｜${NO}`], [b, `Amazon.co.jp｜${RAW}`], [c, `Amazon.co.jp｜${HIDDEN}`]]));
  });

  it("先恢复甲，再恢复乙：是合并改了写法才撞上的，两张都在，说一句，列进「重复的订单」；丙也回得来", async () => {
    const { a, b, c } = await three();
    expect(await restore(await trash(a))).toEqual(DONE);
    expect(await restore(await trash(b))).toEqual({ failed: [], notes: [expect.stringContaining("重复的订单")] });
    const { groups } = (await call(db, "GET", "/api/orders/duplicates")).json as { groups: { orders: { id: string }[] }[] };
    expect(groups.map((g) => g.orders.map((o) => o.id).sort())).toEqual([[a, b].sort()]);
    expect(await restore(await trash(c))).toEqual(DONE);
    expect(await keys()).toEqual(new Map([[a, `Amazon.co.jp｜${NO}`], [b, `Amazon.co.jp｜${RAW}`], [c, `Amazon.co.jp｜${HIDDEN}`]]));
  });

  it("乙删掉了；丁合进丙，丙的合并键改成了和乙一样，丁又永久删除了：恢复乙，两张都在，列进「重复的订单」", async () => {
    const [b, c, d] = [await order(NO), await order(RAW), await order(HIDDEN)];
    await del(b);
    await merge(c, d);
    await post("/api/trash/purge", { ids: await trash(d) });
    expect(await restore(await trash(b))).toEqual({ failed: [], notes: [expect.stringContaining("重复的订单")] });
    const { groups } = (await call(db, "GET", "/api/orders/duplicates")).json as { groups: { orders: { id: string }[] }[] };
    expect(groups.map((g) => g.orders.map((o) => o.id).sort())).toEqual([[b, c].sort()]);
  });

  it("乙合进甲、甲删了，同号的又录了一张：不恢复，说清怎么换回来；照着做，两张都回来", async () => {
    const [a, b] = [await order(NO), await order(RAW)];
    await merge(a, b);
    await del(a);
    const again = await order(NO);
    const { failed } = await restore(await trash(a, b));
    expect(failed).toEqual([expect.stringMatching(/看板上已有同一订单.*先删掉看板上那张，再恢复这一张/), expect.stringContaining("先恢复那一单")]);
    await del(again);
    expect(await restore(await trash(a, b))).toEqual(DONE);
    expect(await alive(a, b, again)).toBe(2);
  });
});
