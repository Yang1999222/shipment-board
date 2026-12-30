/**
 * v3.7.1 取消（人点的、来信的、恢复的）和合并、恢复合掉的单混着来（orders/mailCancel.ts、orders/unmerge.ts）。
 * 信都按「认准了是哪张单」之后的那一步走。单号、商品全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import type { StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, deletedShipments, fxRates, orderItems, orderPackages, orders, packages } from "../../server/db/schema.ts";
import { healShippedCancelled } from "../../server/services/orders/cancelHeal.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { appendPackageEvent } from "../../server/services/orders/packageOps.ts";
import { applyMailExtractUpdate } from "../../server/services/orders/writes.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const NO = "250-9320001-1000001";
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, "250-9320009-1000009"] as const;
const [CUP, LAMP] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"] as const;
const [T1, T2, T3] = ["JD9320000001", "JD9320000002", "JD9320000003"] as const;

let db: AppDb;
let client: PGlite;
let clear = "";
let n = 0;
const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const empty: string[] = [];
  for (const { t } of await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public'")) if (!/migrations$/.test(t) && !(await rowsOf(`select 1 from "${t}" limit 1`)).length) empty.push(`"${t}"`);
  clear = `truncate ${empty.join(", ")} cascade`;
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec(clear);
  n = 0;
  // 1 日元 = 0.05 元
  await db.insert(fxRates).values({ day: "2026-12-01", source: "history", fetchedAt: new Date(), rates: { USD: "1", CNY: "7", JPY: "140" } });
});

// —— 造数据、点按钮、来信 ——
type Line = readonly [name: string, quantity: number];
async function order(lines: readonly Line[], ...boxes: [no: string, stage: string][]): Promise<string> {
  const orderNo = NOS[n]!;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "JPY", amount: "1000", orderedAt: new Date("2026-12-01T03:00:00Z"), createdAt: new Date(Date.UTC(2026, 11, 1, n++)) }).returning();
  if (lines.length) await db.insert(orderItems).values(lines.map(([name, quantity]) => ({ orderId: o!.id, name, quantity })));
  for (const [trackingNo, stage] of boxes) {
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo, stage }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  }
  await refreshOrderStatus(db, o!.id);
  return o!.id;
}
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const merge = (keepId: string, dropIds: string[], itemsFrom = keepId) => ok("POST", "/api/orders/merge", { keepId, dropIds, itemsFrom });
const trashOf = async (orderId: string) => (await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, orderId))).map((r) => r.id);
const back = async (...orderIds: string[]) => {
  const r = await ok("POST", "/api/trash/restore", { ids: (await Promise.all(orderIds.map(trashOf))).flat() });
  if (r.failed.length || !r.restored.length) throw new Error(`恢复失败 ${JSON.stringify(r)}`);
};
const cancel = (id: string) => ok("POST", `/api/orders/${id}/cancel`, {});
const undo = (id: string) => ok("POST", `/api/orders/${id}/cancel/undo`, {});
type Mail = Parameters<typeof applyMailExtractUpdate>[2];
const mail = (id: string, input: Mail) => applyMailExtractUpdate(db, id, { actor: "mail_job", ...input });
const cancelMail = (id: string, ...lines: Line[]) => mail(id, { status: "已取消", items: lines.map(([name, quantity]) => ({ name, quantity })) });
const shipMail = (id: string) => mail(id, { status: "运输中" });

// —— 看结果 ——
/** 状态｜商品（× = 取消了）｜包裹 */
const look = async (id: string) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  const items = (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => `${i.name === CUP ? "杯" : "灯"}${i.quantity}${i.cancelled ? "×" : ""}`).sort();
  const boxes = (await db.select({ no: packages.trackingNo, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id))).map((p) => `${p.no!.slice(-1)}:${p.stage}`).sort();
  return `${o!.status}｜${items.join(" ")}｜${boxes.join(" ")}`;
};
/** 库存几件、占用多少钱 */
const stock = async () => {
  await ensureStock(db);
  const page = (await ok("GET", "/api/stock?size=200")) as StockPage;
  return { 件: page.units.length, 占用: Number(page.capital!.total) };
};
/** 再算一次状态，什么都不该变 */
const again = async (...ids: string[]) => {
  const before = await Promise.all(ids.map(look));
  for (const id of ids) await refreshOrderStatus(db, id);
  expect(await Promise.all(ids.map(look)), "再算一次状态就变了").toEqual(before);
};

describe("取消是合过来的那张带来的，保留的单也认得", () => {
  it.each(["留的", "合掉的"] as const)("两张都是信取消的，件数以%s为准：来了发货信就恢复", async (from) => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await cancelMail(h);
    await cancelMail(m);
    await merge(h, [m], from === "留的" ? h : m);
    expect(await look(h)).toBe(`已取消｜杯${from === "留的" ? 1 : 2}×｜`);
    await shipMail(h);
    expect(await look(h)).toBe(`待发货｜杯${from === "留的" ? 1 : 2}｜`);
  });
  it("留的没取消、件数照信取消的那张：来了发货信就恢复", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await cancelMail(m);
    await merge(h, [m], m);
    await shipMail(h);
    expect(await look(h)).toBe("待发货｜杯2｜");
  });
  it("隔了两层合并也认得", async () => {
    const [h, m, c] = [await order([[CUP, 1]]), await order([[CUP, 2]]), await order([[CUP, 3]])];
    for (const id of [h, m, c]) await cancelMail(id);
    await merge(m, [c], c);
    await merge(h, [m], m);
    await shipMail(h);
    expect(await look(h)).toBe("待发货｜杯3｜");
  });
  it.each(["来信", "人点"] as const)("两张都是%s取消的，各有一个包裹：点恢复，两个包裹都回到取消前的样子", async (who) => {
    const [h, m] = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 1]], [T2, "pending_ship"])];
    for (const id of [h, m]) await (who === "来信" ? cancelMail(id) : cancel(id));
    await merge(h, [m]);
    expect(await look(h)).toBe("已取消｜杯1×｜1:cancelled 2:cancelled");
    await undo(h);
    expect(await look(h)).toBe("待发货｜杯1｜1:pending_ship 2:pending_ship");
  });
  it("取消前的包裹同一个单号、并成了一个：点恢复也回到取消前的样子", async () => {
    const [h, m] = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 1]], [T1, "pending_ship"])];
    await cancelMail(m);
    await cancelMail(h);
    await merge(h, [m]);
    await undo(h);
    expect(await look(h)).toBe("待发货｜杯1｜1:pending_ship");
  });
  it("合掉的那张人恢复过：以后的取消信只提醒，不动", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 1]])];
    await cancelMail(m);
    await undo(m);
    await merge(h, [m]);
    await cancelMail(h);
    expect(await look(h)).toBe("待发货｜杯1｜");
  });
  it("一张是人取消的、一张是信取消的：发货信不带回来", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 1]])];
    await cancelMail(h);
    await cancel(m);
    await merge(h, [m]);
    await shipMail(h);
    expect(await look(h)).toBe("已取消｜杯1×｜");
    await back(m);
    expect([await look(h), await look(m)]).toEqual(["已取消｜杯1×｜", "已取消｜杯1×｜"]);
  });
  it("合掉的那张恢复回去了：留的单不再算它的", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 1]])];
    await cancelMail(h);
    await cancel(m);
    await merge(h, [m]);
    await back(m);
    await shipMail(h);
    await shipMail(m);
    expect([await look(h), await look(m)]).toEqual(["待发货｜杯1｜", "已取消｜杯1×｜"]);
  });
  it("合掉的那张永久删除了：它的取消归留的单，发货信照样恢复", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await cancelMail(h);
    await cancelMail(m);
    await merge(h, [m], m);
    await ok("POST", "/api/trash/purge", { ids: await trashOf(m) });
    await shipMail(h);
    expect(await look(h)).toBe("待发货｜杯2｜");
  });
});

describe("启动时补算（退回旧版用过一阵的）", () => {
  it.each([["来信", 1, "运输中｜杯2｜1:in_transit"], ["人点", 0, "已取消｜杯2×｜1:in_transit"]] as const)("取消记在合掉的那张名下，%s取消的，后来发货了：补算 %i 单", async (who, healed, want) => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await (who === "来信" ? cancelMail(m) : cancel(m));
    await merge(h, [m], m);
    // 旧版来了发货信：只挂上包裹，不重算
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: T1, stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: h, packageId: p!.id });
    expect(await healShippedCancelled(db)).toBe(healed);
    expect(await look(h)).toBe(want);
    expect(await healShippedCancelled(db)).toBe(0);
  });
});

describe("合着时取消、恢复的，拆开以后两张都算", () => {
  const two = async () => [await order([[CUP, 2], [LAMP, 1]], [T1, "pending_ship"]), await order([[CUP, 3], [LAMP, 1]], [T2, "pending_ship"])] as const;
  it.each([["来信", "留的"], ["来信", "合掉的"], ["人点", "留的"], ["人点", "合掉的"]] as const)("%s取消整单、件数以%s为准：两张都是已取消，不冒出件来；再点恢复，各自回来", async (who, from) => {
    const [h, m] = await two();
    const before = [await look(h), await look(m), await stock()];
    await merge(h, [m], from === "留的" ? h : m);
    await (who === "来信" ? cancelMail(h) : cancel(h));
    await back(m);
    expect([await look(h), await look(m)]).toEqual(["已取消｜杯2× 灯1×｜1:cancelled", "已取消｜杯3× 灯1×｜2:cancelled"]);
    expect(await stock()).toEqual({ 件: 0, 占用: 0 });
    await again(h, m);
    if (who === "来信") {
      await shipMail(h);
      await shipMail(m);
    } else {
      await undo(h);
      await undo(m);
    }
    expect([await look(h), await look(m), await stock()]).toEqual(before);
  });
  it.each(["留的", "合掉的"] as const)("来信只取消一样、件数以%s为准：两张都只取消那一样；人恢复留的那张，合掉的不跟着变", async (from) => {
    const [h, m] = await two();
    await merge(h, [m], from === "留的" ? h : m);
    await cancelMail(h, [CUP, 3]);
    await back(m);
    expect([await look(h), await look(m)]).toEqual(["待发货｜杯2× 灯1｜1:pending_ship", "待发货｜杯3× 灯1｜2:pending_ship"]);
    await undo(h);
    expect([await look(h), await look(m)]).toEqual(["待发货｜杯2 灯1｜1:pending_ship", "待发货｜杯3× 灯1｜2:pending_ship"]);
  });
  it.each(["留的", "合掉的"] as const)("本来两张都取消了，件数以%s为准，合着时点了恢复：拆开以后两张都没取消，包裹也回来", async (from) => {
    const [h, m] = await two();
    const before = [await look(h), await look(m), await stock()];
    await cancelMail(h);
    await cancelMail(m);
    await merge(h, [m], from === "留的" ? h : m);
    await undo(h);
    await back(m);
    expect([await look(h), await look(m), await stock()]).toEqual(before);
    // 人恢复过：以后的取消信两张都只提醒
    await cancelMail(m);
    expect(await look(m)).toBe(before[1]);
  });
  it.each(["留的", "合掉的"] as const)("合着时人点取消、又点恢复，件数以%s为准：信先取消过的那样，在哪张取消的还是取消，另一张的回来", async (from) => {
    const [h, m] = await two();
    await cancelMail(m, [LAMP, 1]);
    const before = [await look(h), await look(m), await stock()];
    await merge(h, [m], from === "留的" ? h : m);
    await cancel(h);
    await undo(h);
    await back(m);
    expect([await look(h), await look(m), await stock()]).toEqual(before);
    // 那样是信取消的：以后发货了照样带回来
    await mail(m, { status: "运输中", items: [{ name: LAMP, quantity: 1 }] });
    expect(await look(m)).toBe("待发货｜杯3 灯1｜2:pending_ship");
  });
  it("合掉的包裹并进了留的那个：取消、恢复都跟着", async () => {
    const [h, m] = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 1]], [T1, "pending_ship"])];
    await merge(h, [m]);
    await cancelMail(h);
    await back(m);
    expect([await look(h), await look(m)]).toEqual(["已取消｜杯1×｜1:cancelled", "已取消｜杯1×｜1:cancelled"]);
    await undo(m);
    expect([await look(h), await look(m)]).toEqual(["已取消｜杯1×｜1:cancelled", "待发货｜杯1｜1:pending_ship"]);
  });
  it("没有商品明细的单：合着时取消，拆开以后两张都是已取消", async () => {
    const [h, m] = [await order([]), await order([])];
    await merge(h, [m]);
    await cancelMail(h);
    await back(m);
    expect([await look(h), await look(m)]).toEqual(["已取消｜｜", "已取消｜｜"]);
    await again(h, m);
    await undo(m);
    expect([await look(h), await look(m)]).toEqual(["已取消｜｜", "待发货｜｜"]);
  });
  it("同名的两行只算一件，合着时恢复了其中一行：拆开以后两张各有一件", async () => {
    const [h, m] = [await order([[CUP, 1], [CUP, 1]]), await order([[CUP, 1], [CUP, 1]])];
    await merge(h, [m]);
    await cancel(h);
    const [one] = await db.select().from(orderItems).where(eq(orderItems.orderId, h));
    await ok("POST", `/api/orders/${h}/cancel/undo`, { itemIds: [one!.id] });
    await back(m);
    expect(await look(h)).toBe("待发货｜杯1 杯1×｜");
    expect((await look(m)).slice(0, 6)).toBe("待发货｜杯1");
    expect((await stock()).件).toBe(2);
  });
  it("合着时只取消一样、单上什么都不剩了，包裹跟着取消：拆开以后，还有别的商品的那张和它的包裹照旧", async () => {
    for (const from of ["留的", "合掉的"] as const) {
      await client.exec(clear);
      n = 0;
      const [h, m] = [await order([[CUP, 3]]), await order([[CUP, 2], [LAMP, 2]], [T1, "pending_ship"])];
      const [keep, drop] = from === "留的" ? [h, m] : [m, h];
      await cancelMail(m, [CUP, 2]);
      await merge(keep, [drop], h);
      await cancelMail(keep, [CUP, 3]);
      expect(await look(keep)).toBe("已取消｜杯3×｜1:cancelled");
      await back(drop);
      expect([await look(h), await look(m)]).toEqual(["已取消｜杯3×｜", "待发货｜杯2× 灯2｜1:pending_ship"]);
      await again(h, m);
    }
  });
  it("三张合在一起，照的是第一张，只取消一样：先恢复哪张，都各自取消那一样", async () => {
    const [h, m, c] = [await order([[CUP, 2], [LAMP, 3]]), await order([[CUP, 2], [LAMP, 3]]), await order([[CUP, 2]])];
    await merge(h, [m], m);
    await merge(h, [c]);
    await cancelMail(h, [CUP, 2]);
    await back(m);
    await back(c);
    expect(await Promise.all([h, m, c].map(look))).toEqual(["待发货｜杯2× 灯3｜", "待发货｜杯2× 灯3｜", "已取消｜杯2×｜"]);
  });
  it("隔了两层，中间那张没有取消的那样：最里面那张有的，也取消", async () => {
    const [h, m, c] = [await order([[CUP, 3], [LAMP, 1]]), await order([[CUP, 2]]), await order([[CUP, 1], [LAMP, 1]])];
    await merge(m, [c]);
    await merge(h, [m]);
    await cancelMail(h, [LAMP, 1]);
    await back(m);
    await back(c);
    expect(await Promise.all([h, m, c].map(look))).toEqual(["待发货｜杯3 灯1×｜", "待发货｜杯2｜", "待发货｜杯1 灯1×｜"]);
  });
  it("隔了两层：一层一层拆回去，都是已取消", async () => {
    const [h, m, c] = [await order([[CUP, 1]]), await order([[CUP, 2]]), await order([[CUP, 3]])];
    await merge(m, [c], c);
    await merge(h, [m], m);
    await cancelMail(h);
    await back(m);
    await back(c);
    expect(await Promise.all([h, m, c].map(look))).toEqual(["已取消｜杯1×｜", "已取消｜杯2×｜", "已取消｜杯3×｜"]);
    expect((await stock()).件).toBe(0);
  });
});

describe("最新动态跟着现在的样子", () => {
  const said = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await db.select({ v: orders.latestSummary }).from(orders).where(eq(orders.id, id)))[0]!.v));
  it("留的那张已取消、件数照没取消的那张：不再写已取消；恢复以后又写回来", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await cancelMail(h);
    expect(await said(h, m)).toEqual(["已取消", null]);
    await merge(h, [m], m);
    expect(await said(h)).toEqual(["待发货"]);
    await back(m);
    expect(await said(h, m)).toEqual(["已取消", null]);
  });
  it("已取消的合进了没取消的那张：不把「已取消」抄过来", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await cancelMail(m);
    await merge(h, [m]);
    expect(await said(h)).toEqual([null]);
    await back(m);
    expect(await said(h, m)).toEqual([null, "已取消"]);
  });
  it("三张合在一起、件数照已取消的那张，分两次恢复：留的单写回原来那样", async () => {
    const [h, m, c] = [await order([[CUP, 2], [LAMP, 3]]), await order([[CUP, 3]], [T1, "in_transit"]), await order([[CUP, 3]])];
    await cancelMail(h, [LAMP, 3]);
    await cancelMail(c);
    const before = [await look(h), ...(await said(h))];
    await merge(h, [m, c], c);
    await back(m);
    expect([await look(h), ...(await said(h))]).toEqual(["已取消｜杯3×｜", "已取消"]);
    await back(c);
    expect([await look(h), ...(await said(h))]).toEqual(before);
  });
  it("留的单写着别的话、分两次恢复，中间变过已取消：那句话还在", async () => {
    const [h, m, c] = [await order([[CUP, 3]], [T1, "in_transit"]), await order([[CUP, 2]]), await order([[CUP, 1]])];
    await cancelMail(h, [CUP, 3]);
    await cancelMail(c);
    const before = [await look(h), ...(await said(h))];
    expect(before[1]).toContain("没有动");
    await merge(h, [m, c], c);
    const [p] = await db.select().from(packages).where(eq(packages.trackingNo, T1));
    await db.insert(packages).values({ carrier: "京东", trackingNo: T2, stage: "pending_ship" }).returning().then(([x]) => db.insert(orderPackages).values({ orderId: h, packageId: x!.id }));
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: h, packageId: p!.id }] });
    await back(m);
    expect((await look(h)).slice(0, 3)).toBe("已取消");
    await ok("POST", "/api/trash/restore", { ids: (await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.packageId, p!.id))).map((r) => r.id) });
    await back(c);
    expect(await said(h)).toEqual([before[1]]);
    expect((await look(h)).slice(0, 7)).toBe("运输中｜杯3｜");
  });
  it("合着时来信取消了一样：拆开以后两张都写着那样已取消", async () => {
    const [h, m] = [await order([[CUP, 1], [LAMP, 1]]), await order([[CUP, 2], [LAMP, 1]])];
    await merge(h, [m]);
    await cancelMail(h, [LAMP, 1]);
    await back(m);
    expect(await said(h, m)).toEqual([`「${LAMP}」已取消`, `「${LAMP}」已取消`]);
  });
  it("合着时因为包裹在路上自动恢复了：拆开以后又是已取消，动态也是", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]], [T2, "pending_ship"])];
    await cancelMail(h);
    await merge(h, [m]);
    await ok("POST", `/api/orders/${h}/packages`, { carrier: "京东", trackingNo: T1, stage: "in_transit" });
    expect([await look(h), ...(await said(h))]).toEqual(["运输中｜杯1｜1:in_transit 2:pending_ship", "运输中"]);
    const [p] = await db.select().from(packages).where(eq(packages.trackingNo, T1));
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: h, packageId: p!.id }] });
    await back(m);
    expect([await look(h), ...(await said(h))]).toEqual(["已取消｜杯1×｜", "已取消"]);
  });
});

describe("人点取消", () => {
  it("信先取消过其中一样、还有两个包裹在路上：点了就是已取消", async () => {
    const h = await order([[CUP, 1], [LAMP, 1]], [T1, "in_transit"], [T2, "in_transit"]);
    await cancelMail(h, [LAMP, 1]);
    await cancel(h);
    expect(await look(h)).toBe("已取消｜杯1× 灯1×｜1:cancelled 2:cancelled");
    await undo(h);
    expect(await look(h)).toBe("运输中｜杯1 灯1×｜1:in_transit 2:in_transit");
  });
});

describe("只因为包裹在路上才自动恢复的，拆开以后看各自的包裹", () => {
  it.each(["留的", "合掉的"] as const)("%s那张是信取消的，另一张的包裹在路上：合着时没取消；拆开以后它还是已取消，点恢复照样管用", async (which) => {
    const [h, m] = [await order([[CUP, 1]], ...(which === "留的" ? [] : [[T1, "in_transit"] as [string, string]])), await order([[CUP, 2]], ...(which === "留的" ? [[T1, "in_transit"] as [string, string]] : []))];
    const off = which === "留的" ? h : m;
    await cancelMail(off);
    const before = [await look(h), await look(m), await stock()];
    await merge(h, [m], off);
    expect((await look(h)).slice(0, 5)).toBe("运输中｜杯");
    await back(m);
    expect([await look(h), await look(m), await stock()]).toEqual(before);
    await again(h, m);
    await shipMail(off);
    expect(await look(off)).toBe(`待发货｜杯${which === "留的" ? 1 : 2}｜`);
  });
});

describe("自动恢复过，几张分开恢复", () => {
  it("第一张恢复后留的单又是已取消：第二张本来没取消，恢复回来还是没取消", async () => {
    const [h, m, c] = [await order([[CUP, 1]]), await order([[CUP, 2]], [T1, "in_transit"]), await order([[CUP, 3]], [T2, "pending_ship"])];
    await cancelMail(h);
    const before = [await look(h), await look(m), await look(c), await stock()];
    await merge(h, [m, c]);
    expect(await look(h)).toBe("运输中｜杯1｜1:in_transit 2:pending_ship");
    await back(m);
    await back(c);
    expect([await look(h), await look(m), await look(c), await stock()]).toEqual(before);
  });
  it("合着时一直没取消的共用包裹，拆开以后不会变成已取消", async () => {
    const [h, m, c, other] = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 2]], [T1, "pending_ship"]), await order([[CUP, 3]], [T2, "in_transit"]), await order([[CUP, 4]])];
    const [p] = await db.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, m));
    await db.insert(orderPackages).values({ orderId: other, packageId: p!.id });
    await cancelMail(h);
    const before = [await look(h), await look(m), await look(c), await look(other), await stock()];
    await merge(h, [m]);
    await merge(c, [h], h);
    await back(h);
    await back(m);
    expect([await look(h), await look(m), await look(c), await look(other), await stock()]).toEqual(before);
  });
});

describe("拆开的同时，留的单自己的包裹在路上", () => {
  it("信取消的单合进了没取消的，合着时加了在路上的包裹：拆开以后留的单没取消，再算一次也不变", async () => {
    const [h, m] = [await order([[CUP, 1]]), await order([[CUP, 2]])];
    await cancelMail(h);
    await merge(h, [m], m);
    await ok("POST", `/api/orders/${h}/packages`, { carrier: "京东", trackingNo: T1, stage: "in_transit" });
    expect(await look(h)).toBe("运输中｜杯2｜1:in_transit");
    await back(m);
    expect([await look(h), await look(m)]).toEqual(["运输中｜杯1｜1:in_transit", "待发货｜杯2｜"]);
    await again(h, m);
  });
});

describe("已取消、包裹又不在看板上了：再算一次状态也不变", () => {
  const gone = async () => {
    const [h, m] = [await order([[CUP, 2]], [T1, "cancelled"]), await order([[CUP, 1]], [T2, "in_transit"])];
    await merge(h, [m]);
    const [p] = await db.select().from(packages).where(eq(packages.trackingNo, T1));
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: h, packageId: p!.id }] });
    await back(m);
    return h;
  };
  it("再算一次、来一封确认信，都还是已取消，不多出件", async () => {
    const h = await gone();
    expect(await look(h)).toBe("已取消｜杯2｜");
    await again(h);
    await mail(h, { status: "待发货", items: [{ name: CUP, quantity: 2 }] });
    expect(await look(h)).toBe("已取消｜杯2｜");
    expect((await stock()).件).toBe(1);
  });
  it("点恢复就回到待发货", async () => {
    const h = await gone();
    await undo(h);
    expect(await look(h)).toBe("待发货｜杯2｜");
    await again(h);
  });
  it("并进没取消的、件数照没取消的：不会还是已取消", async () => {
    const [h, m] = [await gone(), (await rowsOf<{ id: string }>("select o.id from orders o join order_packages l on l.order_id = o.id"))[0]!.id];
    const c = await order([[CUP, 1]]);
    await merge(h, [c], c);
    expect((await look(h)).slice(0, 3)).toBe("待发货");
    await back(c);
    expect((await look(h)).slice(0, 3)).toBe("已取消");
    expect((await look(m)).slice(0, 3)).toBe("运输中");
  });
});

describe("取消了的和没取消的合并、再恢复：件数、库存、占用资金前后一样", () => {
  for (const off of ["留的", "合掉的"] as const) for (const from of ["留的", "合掉的"] as const) for (const who of ["来信", "人点"] as const) {
    it(`${who}取消了${off}那张，件数以${from}为准`, async () => {
      const [h, m] = [await order([[CUP, 2]], [T1, "pending_ship"]), await order([[CUP, 3], [LAMP, 1]], [T2, "pending_ship"], [T3, "pending_ship"])];
      await (who === "来信" ? cancelMail : cancel)(off === "留的" ? h : m);
      const before = [await look(h), await look(m), await stock()];
      await merge(h, [m], from === "留的" ? h : m);
      const dead = off === from;
      expect((await look(h)).slice(0, 3)).toBe(dead ? "已取消" : "待发货");
      expect((await stock()).件).toBe(dead ? 0 : from === "留的" ? 2 : 4);
      await back(m);
      expect([await look(h), await look(m), await stock()]).toEqual(before);
      await again(h, m);
    });
  }
  it("件数照没取消的那张，那张永久删除了再恢复别的单：留的单不变回已取消，货还在", async () => {
    const [h, m, c] = [await order([[LAMP, 1]]), await order([[CUP, 2]]), await order([[LAMP, 3]])];
    await cancel(h);
    await merge(h, [m, c], m);
    await ok("POST", "/api/trash/purge", { ids: await trashOf(m) });
    expect(await look(h), "前提：照的是没取消的那张").toBe("待发货｜杯2｜");
    await back(c);
    expect([await look(h), await look(c), (await stock()).件]).toEqual(["待发货｜杯2｜", "待发货｜灯3｜", 5]);
    await again(h, c);
  });
  /** 旧单子：商品没标取消，只有状态写着 */
  const cancelledOld = (id: string) => db.update(orders).set({ status: "已取消" }).where(eq(orders.id, id));
  it("件数照的那张恢复回去了，永久删除的是另一张：留的单照旧变回已取消", async () => {
    const [h, m, c] = [await order([[LAMP, 1]]), await order([[CUP, 2]]), await order([[LAMP, 3]])];
    await cancelledOld(h);
    await merge(h, [m, c], c);
    await ok("POST", "/api/trash/purge", { ids: await trashOf(m) });
    await back(c);
    expect([await look(h), await look(c), (await stock()).件]).toEqual(["已取消｜灯1｜", "待发货｜灯3｜", 3]);
    await again(h, c);
  });
  it("件数照的那张是已取消的旧单，永久删除了再恢复别的单：留的单还是合着时的样子", async () => {
    const [h, m, c] = [await order([[LAMP, 1]]), await order([[CUP, 2]]), await order([[LAMP, 3]])];
    await cancelledOld(m);
    await merge(h, [m, c], m);
    const was = await look(h);
    await ok("POST", "/api/trash/purge", { ids: await trashOf(m) });
    await back(c);
    expect(await look(h)).toBe(was);
    await again(h, c);
  });
});

describe("分不尽的一分钱", () => {
  it("两张单合用一个包裹、有一件没填成本：改一改订单，占用资金不跟着变", async () => {
    const [h, m] = [await order([[CUP, 1]], [T1, "in_transit"]), await order([[LAMP, 2]])];
    const [p] = await db.select().from(packages).where(eq(packages.trackingNo, T1));
    await db.insert(orderPackages).values({ orderId: m, packageId: p!.id });
    await db.update(orders).set({ amount: null }).where(eq(orders.id, m));
    await db.insert(costEntries).values({ kind: "forwarding", scopeType: "package", scopeId: p!.id, amount: "10", currency: "CNY", paidAt: new Date("2026-12-02T03:00:00Z") });
    const first = await stock();
    for (const id of [h, m, h]) {
      await db.update(orders).set({ status: "待发货" }).where(eq(orders.id, id));
      await refreshOrderStatus(db, id);
      expect(await stock()).toEqual(first);
    }
  });
});

/** 两张单的货装在同一个包裹里 */
const share = async (id: string, no: string) => {
  const [p] = await db.select().from(packages).where(eq(packages.trackingNo, no));
  await db.insert(orderPackages).values({ orderId: id, packageId: p!.id });
  await refreshOrderStatus(db, id);
};
const move = async (no: string, stage: string, ...ids: string[]) => {
  await db.update(packages).set({ stage }).where(eq(packages.trackingNo, no));
  for (const id of ids) await refreshOrderStatus(db, id);
};
describe("两张单共用一个包裹，取消一张，再合并、拆开", () => {
  const WHO = [["人点", cancel], ["来信", (id: string) => cancelMail(id)]] as const;
  for (const [who, off] of WHO) for (const from of ["取消的", "没取消的"] as const) for (const keep of ["取消的", "没取消的"] as const) for (const stage of ["pending_ship", "in_transit"] as const)
    it(`${who}取消一张，留${keep}、照${from}，包裹 ${stage}：前后一样；再恢复取消，各自对`, async () => {
      const [a, b] = [await order([[CUP, 1]], [T1, stage]), await order([[CUP, 2]])];
      await share(b, T1);
      const zero = [await look(a), await look(b)];
      await off(a);
      const was = [await look(a), await look(b), await stock()];
      const [k, d] = keep === "取消的" ? [a, b] : [b, a];
      await merge(k, [d], from === "取消的" ? a : b);
      expect(await look(k)).toBe(from === "取消的" && !(who === "来信" && stage === "in_transit") ? `已取消｜杯1×｜1:${stage}` : `${stage === "in_transit" ? "运输中" : "待发货"}｜杯${from === "取消的" ? 1 : 2}｜1:${stage}`);
      await again(k);
      await back(d);
      expect([await look(a), await look(b), await stock()]).toEqual(was);
      await again(a, b);
      if (was[0] !== zero[0]) { await undo(a); expect([await look(a), await look(b)]).toEqual(zero); }
    });
  for (const [who, off] of WHO) for (const from of [0, 1]) for (const keep of [0, 1])
    it(`合着时${who}取消整单（留 ${keep}、照 ${from}）：拆开都是已取消；恢复一张，另一张不跟着`, async () => {
      const ids = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 2]])] as const;
      await share(ids[1], T1);
      const [k, d] = [ids[keep]!, ids[1 - keep]!];
      await merge(k, [d], ids[from]!);
      await off(k);
      await back(d);
      expect([await look(ids[0]), await look(ids[1]), (await stock()).件]).toEqual(["已取消｜杯1×｜1:cancelled", "已取消｜杯2×｜1:cancelled", 0]);
      await undo(d);
      expect([await look(d), await look(k)]).toEqual([`待发货｜杯${2 - keep}｜1:pending_ship`, `已取消｜杯${keep + 1}×｜1:pending_ship`]);
      await move(T1, "in_transit", ...ids);
      expect([await look(d), await look(k)]).toEqual([`运输中｜杯${2 - keep}｜1:in_transit`, `已取消｜杯${keep + 1}×｜1:in_transit`]);
      await undo(k);
      expect(await look(k)).toBe(`运输中｜杯${keep + 1}｜1:in_transit`);
      await again(...ids);
    });
  for (const [who, off] of WHO) for (const keep of [0, 1])
    it(`没有商品明细的两张，合着时${who}取消（留 ${keep}）：恢复一张，另一张还是已取消`, async () => {
      const ids = [await order([], [T1, "pending_ship"]), await order([])] as const;
      await share(ids[1], T1);
      const [k, d] = [ids[keep]!, ids[1 - keep]!];
      await merge(k, [d]);
      await off(k);
      await back(d);
      expect([await look(k), await look(d)]).toEqual(["已取消｜｜1:cancelled", "已取消｜｜1:cancelled"]);
      await undo(d);
      await again(k, d);
      expect([await look(k), await look(d)]).toEqual(["已取消｜｜1:pending_ship", "待发货｜｜1:pending_ship"]);
    });
  it.each([0, 1])("合着时来信取消了一样、单上什么都不剩了，拆开以后另一张还有别的商品（留 %i）：包裹照旧", async (keep) => {
    const ids = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 1], [LAMP, 1]])] as const;
    await share(ids[1], T1);
    const [k, d] = [ids[keep]!, ids[1 - keep]!];
    await merge(k, [d], ids[0]);
    await cancelMail(k, [CUP, 1]);
    expect(await look(k)).toBe("已取消｜杯1×｜1:cancelled");
    await back(d);
    expect([await look(ids[0]), await look(ids[1])]).toEqual(["已取消｜杯1×｜1:pending_ship", "待发货｜杯1× 灯1｜1:pending_ship"]);
    await again(...ids);
    await move(T1, "in_transit", ...ids);
    expect([await look(ids[0]), await look(ids[1])]).toEqual(["已取消｜杯1×｜1:in_transit", "运输中｜杯1× 灯1｜1:in_transit"]);
  });
  for (const [who, off] of WHO) for (const lines of [[[CUP, 1]], []] as Line[][])
    it(`一张在最近删除里，${who}取消另一张（商品 ${lines.length} 行）；恢复回来的没取消，包裹也回到原来那一步`, async () => {
      const [a, b] = [await order(lines, [T1, "at_warehouse"], [T2, "pending_ship"]), await order(lines, [T3, "pending_ship"])];
      await share(b, T1);
      const was = await look(a);
      await ok("POST", "/api/shipments/delete", { items: (await db.select().from(orderPackages).where(eq(orderPackages.orderId, a))).map((l) => ({ orderId: a, packageId: l.packageId })) });
      if (who === "来信") await move(T1, "pending_ship", b);
      await off(b);
      expect(await look(b)).toBe(`已取消｜${lines.length ? "杯1×" : ""}｜1:cancelled 3:cancelled`);
      await back(a);
      if (who === "来信") await move(T1, "at_warehouse", a, b);
      expect([await look(a), await look(b)]).toEqual([was, `已取消｜${lines.length ? "杯1×" : ""}｜1:at_warehouse 3:cancelled`]);
      await again(a, b);
      await undo(b);
      expect(await look(b)).toBe(`待集运｜${lines.length ? "杯1" : ""}｜1:at_warehouse 3:pending_ship`);
    });
  for (const lines of [[[CUP, 1]], []] as Line[][])
    it(`两张先后都取消，只恢复先取消的那张（商品 ${lines.length} 行）：共用的包裹跟着回来，另一张还是已取消`, async () => {
      const [a, b] = [await order(lines, [T1, "at_warehouse"], [T2, "pending_ship"]), await order(lines, [T3, "pending_ship"])];
      await share(b, T1);
      const was = await look(a);
      await cancel(a);
      await cancel(b);
      await undo(a);
      expect([await look(a), await look(b)]).toEqual([was, `已取消｜${lines.length ? "杯1×" : ""}｜1:at_warehouse 3:cancelled`]);
      await again(a, b);
      await undo(b);
      expect(await look(b)).toBe(`待集运｜${lines.length ? "杯1" : ""}｜1:at_warehouse 3:pending_ship`);
    });
  for (const who of ["甲先", "合掉的先", "一起"])
    it(`甲在最近删除里，共用包裹的乙和丙合了又取消；恢复${who}：甲没取消，包裹也没取消`, async () => {
      const [a, b, c] = [await order([[CUP, 1]], [T1, "at_warehouse"]), await order([[CUP, 1]], [T3, "pending_ship"]), await order([[CUP, 1]], [T2, "pending_ship"])];
      await share(b, T1);
      const was = await look(a);
      const [l] = await db.select().from(orderPackages).where(eq(orderPackages.orderId, a));
      await ok("POST", "/api/shipments/delete", { items: [{ orderId: a, packageId: l!.packageId }] });
      await merge(b, [c]);
      await cancel(b);
      if (who !== "一起") await back(who === "甲先" ? a : c);
      if (who === "甲先") await back(c);
      else if (who === "合掉的先") await back(a);
      else await ok("POST", "/api/trash/restore", { ids: (await db.select({ id: deletedShipments.id }).from(deletedShipments)).map((t) => t.id) });
      expect([await look(a), await look(b), await look(c)]).toEqual([was, "已取消｜杯1×｜1:at_warehouse 3:cancelled", "已取消｜杯1×｜2:cancelled"]);
      await again(a, b, c);
      await undo(b);
      expect(await look(b)).toBe("待集运｜杯1｜1:at_warehouse 3:pending_ship");
    });
  it.each([[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]])("留的单没有商品明细、已取消，合了三张再按 %i %i %i 恢复：最新动态还写着已取消", async (...turn) => {
    const a = await order([], [T1, "pending_ship"]);
    const drops = [await order([[CUP, 2]], [T2, "delivered"], [T3, "at_warehouse"]), await order([[CUP, 1]], [T3, "pending_ship"]), await order([[CUP, 2]], [T3, "pending_ship"])];
    await db.update(orders).set({ orderNo: NO, mergeKey: "demo" }).where(eq(orders.id, drops[2]!));
    await cancelMail(a);
    await cancel(a);
    await cancelMail(drops[1]!);
    const said = async () => (await db.select({ s: orders.latestSummary, t: orders.status }).from(orders).where(eq(orders.id, a)))[0];
    const was = await said();
    await merge(a, drops, drops[2]!);
    for (const i of turn) await back(drops[i]!);
    expect(await said()).toEqual(was);
  });
  it.each(["发货信", "人点"])("留的单有个包裹并进了合过来的同号那个，合着时信按名字取消；拆开以后%s照样恢复，包裹都回来", async (who) => {
    const [a, b] = [await order([[CUP, 1]], [T1, "pending_ship"], [T2, "pending_ship"]), await order([[CUP, 1]], [T2, "pending_ship"])];
    const [l] = await db.select().from(orderPackages).where(eq(orderPackages.orderId, b));
    await appendPackageEvent(db, l!.packageId, { occurredAt: "2026-12-02T00:00:00Z", summary: "已下单" });
    const was = await look(a);
    await merge(a, [b]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.packageId, l!.packageId))).toMatchObject([{ orderId: a }]);
    await cancelMail(a, [CUP, 1]);
    await back(b);
    await again(a, b);
    expect([await look(a), await look(b)]).toEqual(["已取消｜杯1×｜1:cancelled 2:cancelled", "已取消｜杯1×｜2:cancelled"]);
    await (who === "人点" ? undo(a) : shipMail(a));
    expect([await look(a), await look(b)]).toEqual([was, "已取消｜杯1×｜2:cancelled"]);
  });
  it("信取消的单在最近删除里时，共用的包裹并进了同号、已到仓的另一个：恢复它、再拆开，都还是已取消", async () => {
    const [a, b, c] = [await order([[CUP, 1]], [T3, "at_warehouse"]), await order([[CUP, 1]], [T3, "pending_ship"]), await order([[CUP, 1]])];
    const [l] = await db.select().from(orderPackages).where(eq(orderPackages.orderId, b));
    await db.insert(orderPackages).values({ orderId: c, packageId: l!.packageId });
    await cancelMail(c);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: c, packageId: l!.packageId }] });
    await merge(a, [b]);
    await back(c);
    await again(c);
    expect(await look(c)).toBe("已取消｜杯1×｜3:at_warehouse");
    await back(b);
    await again(a, b, c);
    expect([await look(b), await look(c)]).toEqual(["待发货｜杯1｜3:pending_ship", "已取消｜杯1×｜3:pending_ship"]);
  });
  it("在最近删除里的那张自己也取消了的，恢复回来，包裹还是已取消", async () => {
    const [a, b] = [await order([[CUP, 1]], [T1, "pending_ship"]), await order([[CUP, 1]])];
    await share(b, T1);
    await cancel(a);
    const [l] = await db.select().from(orderPackages).where(eq(orderPackages.orderId, a));
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: a, packageId: l!.packageId }] });
    await cancel(b);
    await back(a);
    expect([await look(a), await look(b)]).toEqual(["已取消｜杯1×｜1:cancelled", "已取消｜杯1×｜1:cancelled"]);
  });
  it.each([0, 1])("没有商品明细的单，两个自己的包裹、一个和别的单共用的：点了就是已取消，恢复都回来（先建共用的 %i）", async (first) => {
    const boxes = [[T1, "pending_ship"], [T2, "in_transit"], [T3, "at_warehouse"]] as [string, string][];
    const a = await order([], ...(first ? boxes : boxes.toReversed()));
    await share(await order([[CUP, 1]]), T1);
    await cancel(a);
    expect(await look(a)).toBe("已取消｜｜1:pending_ship 2:cancelled 3:cancelled");
    await again(a);
    await undo(a);
    expect(await look(a)).toBe("待集运｜｜1:pending_ship 2:in_transit 3:at_warehouse");
  });
  it.each(["人点", "来信"])("没有商品明细的两张，%s取消一张再合并、拆开：前后一样", async (who) => {
    const [a, b] = [await order([], [T1, "pending_ship"]), await order([[CUP, 1]])];
    await share(b, T1);
    await (who === "人点" ? cancel(a) : cancelMail(a));
    const was = [await look(a), await look(b)];
    for (const [k, d] of [[a, b], [b, a]] as const) {
      await merge(k, [d]);
      await back(d);
      expect([await look(a), await look(b)]).toEqual(was);
      await again(a, b);
    }
  });
});
