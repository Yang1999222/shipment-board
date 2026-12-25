/**
 * v3.7.1 合并、恢复里少见的几处：同单号的包裹、更早删掉的包裹、合并键、已取消、整单金额、包裹没了的信。
 * 每条都恢复到底，和合并前逐表比。数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, deletedShipments, events, mediaImages, orderItemAllocations, orderItems, orderPackages, orders, packageForwarding, packageLegs, packages, reviewItems, sourceRecords, tasks } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { purgeExpiredTrash } from "../../server/services/trash.ts";
import { call } from "./googleFake.ts";

const NO = "250-9310001-1000001";
const KEY = `Amazon.co.jp｜${NO}`;
/** 同一个号的几种写法：旧版本就是这样留下重复的 */
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, `\u202b${NO}`] as const;
const CUP = "DEMO 保温杯 480ml";
const [T1, T2, T3] = ["JD9310000001", "JD9310000002", "JD9310000003"] as const;
const AT = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);

let db: AppDb;
let client: PGlite;
let clear = "";
let n = 0;
/** 第几张单：号的写法各用一种 */
let nth = 0;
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
  n = nth = 0;
});

// —— 造数据 ——
type Box = { no: string | null; stage?: string; legs?: number; bare?: boolean };
type Made = { id: string; item: string; pkgs: string[] };
/** 一张单；每个包裹带一段运输、一条轨迹、一笔费用、一个待办、一张图片、转运信息（bare 的不带）。 */
async function order(boxes: Box[] = [], o: { quantity?: number; name?: string; amount?: string | null; no?: string; alloc?: boolean } = {}): Promise<Made> {
  const orderNo = o.no ?? NOS[nth++]!;
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "JPY", amount: o.amount, createdAt: AT(n++) }).returning();
  const [item] = await db.insert(orderItems).values({ orderId: row!.id, name: o.name ?? CUP, quantity: o.quantity ?? 1 }).returning();
  const pkgs: string[] = [];
  for (const b of boxes) pkgs.push(await box(row!.id, b));
  if (o.alloc) await db.insert(orderItemAllocations).values({ orderItemId: item!.id, packageId: pkgs[0]!, quantity: o.quantity ?? 1 });
  await refreshOrderStatus(db, row!.id);
  return { id: row!.id, item: item!.id, pkgs };
}
async function box(orderId: string, { no, stage = "in_transit", legs = 1, bare }: Box) {
  const i = ++n * 10 + legs;
  const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: no, stage, latestSummary: `摘要${i}`, createdAt: AT(i) }).returning();
  await db.insert(orderPackages).values({ orderId, packageId: p!.id });
  for (let s = 1; s <= legs; s++) await db.insert(packageLegs).values({ packageId: p!.id, seq: s, carrier: "京东", trackingNo: s === legs ? no : `DEMOLEG${i}${s}`, stage: s === legs ? stage : "at_warehouse", closedAt: s === legs ? null : AT(20) });
  if (bare) return p!.id;
  await db.insert(events).values([{ objectType: "package", objectId: p!.id, occurredAt: AT(30), summary: "揽收", fingerprint: `揽收${no}` }, { objectType: "package", objectId: p!.id, occurredAt: AT(31), summary: `到站${i}`, fingerprint: `到站${i}` }]);
  await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: p!.id, amount: String(i), currency: "CNY", paidAt: AT(40) });
  await db.insert(tasks).values({ type: "follow_up", title: `查${i}`, objectType: "package", objectId: p!.id });
  await db.insert(mediaImages).values({ orderId, packageId: p!.id, kind: "package", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") });
  await db.insert(packageForwarding).values({ packageId: p!.id, forwarder: "myus", warehouse: `DEMO 仓${i}` });
  return p!.id;
}

// —— 点按钮 ——
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const merge = (keep: Made, drops: Made[], itemsFrom = keep) => ok("POST", "/api/orders/merge", { keepId: keep.id, dropIds: drops.map((d) => d.id), itemsFrom: itemsFrom.id });
const remove = async (o: Made, ...packageIds: string[]) => {
  const r = await ok("POST", "/api/shipments/delete", { items: packageIds.map((packageId) => ({ orderId: o.id, packageId })) });
  if (r.deleted.length !== packageIds.length) throw new Error(`没删掉 ${JSON.stringify(r)}`);
};
type Back = { failed: { reason: string }[]; notes: { note: string }[] };
const trashed = (what: string) => rowsOf<{ id: string }>(`select id from deleted_shipments where state <> 'purged' and (package_id = '${what}' or (order_deleted and order_id = '${what}'))`);
/** 一起勾上恢复。给单子的编号，或者包裹的编号 */
async function restore(...what: string[]): Promise<Back> {
  const ids = (await Promise.all(what.map(trashed))).flat().map((r) => r.id);
  if (ids.length !== what.length) throw new Error("最近删除里找不到");
  return (await ok("POST", "/api/trash/restore", { ids })) as Back;
}
const back = async (...what: string[]) => {
  const r = await restore(...what);
  if (r.failed.length) throw new Error(`恢复失败 ${JSON.stringify(r.failed)}`);
  return r.notes.map((x) => x.note);
};

// —— 看结果 ——
const boxesOf = async (o: Made) => (await db.select({ id: packages.id }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, o.id)).orderBy(packages.trackingNo, packages.id)).map((p) => p.id);
const nosOf = async (o: Made) => (await db.select({ no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, o.id))).map((p) => p.no).sort();
const row = async (o: Made) => (await db.select().from(orders).where(eq(orders.id, o.id)))[0]!;
const unitsOf = async (o: Made) => {
  await ensureStock(db);
  return rowsOf<{ place: string; package_id: string | null }>(`select u.place, u.package_id from stock_units u join order_items i on i.id = u.order_item_id where i.order_id = '${o.id}' and not u.surplus`);
};
/** 全库。没动过的件是重新生成的，只比每张单几件、在哪；改动时间、流水不比。 */
async function dump() {
  await ensureStock(db);
  const names = (await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public' order by 1")).map((r) => r.t).filter((t) => !["order_list_changes", "audit_logs", "stock_units", "stock_moves", "notion_mirrors", "sync_jobs"].includes(t) && !/migrations$/.test(t));
  const out: Record<string, string[]> = {};
  for (const t of names) {
    const l = await rowsOf<{ j: Record<string, unknown> }>(`select to_jsonb(x) - 'updated_at' - 'row_version' - 'data' as j from "${t}" x`);
    if (l.length) out[t] = l.map((r) => JSON.stringify(r.j)).sort();
  }
  out.件 = (await rowsOf<{ j: string }>("select i.order_id || ' ' || u.place || ' ' || coalesce(u.package_id::text, '') || ' ' || u.surplus as j from stock_units u join order_items i on i.id = u.order_item_id")).map((r) => r.j).sort();
  return out;
}
/** 轨迹、费用、待办、图片都挂在还在的包裹上，一条不少 */
async function nothingLost(boxes: number) {
  const [x] = await rowsOf<Record<string, number>>("select (select count(*) from cost_entries c join order_packages l on l.package_id = c.scope_id)::int as 费用, (select count(*) from tasks t join order_packages l on l.package_id = t.object_id)::int as 待办, (select count(*) from media_images m join order_packages l on l.package_id = m.package_id)::int as 图片, (select count(*) from events e join order_packages l on l.package_id = e.object_id where e.summary like '到站%')::int as 轨迹");
  expect(x).toEqual({ 费用: boxes, 待办: boxes, 图片: boxes, 轨迹: boxes });
}

describe("1 同一个单号，单子上只有一个包裹", () => {
  it("保留的那张上是已取消、又和别的单共用的，合过来的还在走：只留还在走的；已取消的还在别的单上；恢复后和原来一样", async () => {
    const h = await order([{ no: T1, stage: "cancelled" }], { alloc: true });
    const m = await order([{ no: T1 }]);
    const other = await order([], { no: "250-9310009-1000009" });
    await db.insert(orderPackages).values({ orderId: other.id, packageId: h.pkgs[0]! });
    await refreshOrderStatus(db, other.id);
    const before = await dump();
    await merge(h, [m]);
    expect([await boxesOf(h), await boxesOf(other)]).toEqual([m.pkgs, h.pkgs]);
    expect((await row(h)).status).toBe("运输中");
    await nothingLost(2);
    await back(m.id);
    expect(await dump()).toEqual(before);
  });

  it("上面那种，合过来的那张又被永久删除：它的包裹归了留的单，恢复另一张时，已取消的那个不再挂回来", async () => {
    const h = await order([{ no: T1, stage: "cancelled" }], { alloc: true });
    const a = await order([{ no: T2 }]);
    const m = await order([{ no: T1 }]);
    const other = await order([], { no: "250-9310009-1000009" });
    await db.insert(orderPackages).values({ orderId: other.id, packageId: h.pkgs[0]! });
    await merge(h, [a, m]);
    await ok("POST", "/api/trash/purge", { ids: (await trashed(m.id)).map((r) => r.id) });
    await back(a.id);
    expect([await boxesOf(h), await boxesOf(a), await boxesOf(other)]).toEqual([m.pkgs, a.pkgs, h.pkgs]);
    await nothingLost(3);
  });

  // 甲没有包裹、件数照它；留的那张的包裹并进了乙的
  const three = async () => {
    const h = await order([{ no: T1, stage: "at_warehouse" }], { quantity: 2, alloc: true });
    const a = await order([], { quantity: 2 });
    const b = await order([{ no: T1, legs: 2 }, { no: T2 }], { quantity: 2 });
    return { h, a, b, before: await dump() };
  };
  it("三张合一张，先恢复没有包裹的那张：留的单上还是一个，不会多出来；再恢复另一张，和原来一样", async () => {
    const { h, a, b, before } = await three();
    await merge(h, [a, b], a);
    expect(await boxesOf(h)).toEqual(b.pkgs);
    const was = [await unitsOf(h), (await row(h)).status];
    await back(a.id);
    expect(await nosOf(h)).toEqual([T1, T2]);
    expect((await unitsOf(h)).length).toBe(2);
    expect((await row(h)).status).toBe(was[1]);
    await nothingLost(3);
    await back(b.id);
    expect(await dump()).toEqual(before);
  });
  it("反过来先恢复带着包裹的那张：它的包裹跟它走，留的单自己的那个回来", async () => {
    const { h, a, b, before } = await three();
    await merge(h, [a, b], a);
    await back(b.id);
    expect([await boxesOf(h), await boxesOf(b)]).toEqual([h.pkgs, b.pkgs]);
    await nothingLost(3);
    await back(a.id);
    expect(await dump()).toEqual(before);
  });

  // 三张都有同一个单号，丙的留下
  const all = async () => {
    const h = await order([{ no: T1, stage: "cancelled", legs: 2 }, { no: T2 }], { quantity: 3, alloc: true });
    const a = await order([{ no: T1, stage: "cancelled", legs: 2 }]);
    const b = await order([{ no: T1, legs: 3 }], { quantity: 2 });
    await db.insert(sourceRecords).values({ source: "qq_mail", externalId: "m", receivedAt: AT(5), dedupeKey: "m", processResult: { action: "order_created", orderId: h.id, packageId: h.pkgs[0] } });
    await db.insert(reviewItems).values({ reason: "ambiguous_duplicates", candidates: [a, h, b].map((x) => ({ id: x.id })) } as never);
    return { h, a, b, before: await dump() };
  };
  it.each(["h", "a", "b"] as const)("三张都有同一个单号，件数以 %s 为准，恢复一张、另一张还合着：留的单上还是一个；都恢复后和原来一样", async (from) => {
    for (const first of ["a", "b"] as const) {
      await client.exec(clear);
      n = nth = 0;
      const x = await all();
      await merge(x.h, [x.a, x.b], x[from]);
      expect(await nosOf(x.h)).toEqual([T1, T2]);
      await back(x[first].id);
      expect(await nosOf(x.h), `先恢复 ${first}`).toEqual([T1, T2]);
      expect(await nosOf(x[first])).toEqual([T1]);
      await back(x[first === "a" ? "b" : "a"].id);
      expect(await dump(), `先恢复 ${first}`).toEqual(x.before);
    }
  });
  it("v3.7.0 合掉的（没记是因为并哪个包裹改的）：恢复到底，东西都在，第几段接着排", async () => {
    const { h, a, b, before } = await all();
    await merge(h, [a, b], a);
    for (const r of await db.select().from(deletedShipments)) {
      const payload = r.payload as { merged: { keepStatus?: string; moved: { by?: string }[] }[] };
      delete payload.merged[0]!.keepStatus;
      for (const m of payload.merged[0]!.moved) delete m.by;
      await db.update(deletedShipments).set({ payload: payload as never }).where(eq(deletedShipments.id, r.id));
    }
    await back(a.id);
    expect(await nosOf(h)).toEqual([T1, T2]);
    await back(b.id);
    expect(await dump()).toEqual(before);
  });
  it("恢复一张以后，把还合着的那张永久删除：留的单上还是一个，费用、轨迹都在", async () => {
    const { h, a, b } = await all();
    await merge(h, [a, b], b);
    await back(b.id);
    await ok("POST", "/api/trash/purge", { ids: (await trashed(a.id)).map((r) => r.id) });
    expect(await nosOf(h)).toEqual([T1, T2]);
    const [x] = await rowsOf<{ n: number }>("select count(*)::int as n from cost_entries c where exists (select 1 from order_packages l where l.package_id = c.scope_id)");
    expect(x!.n).toBe(4);
  });

  it("留的那张先删掉自己的包裹，再合进来一个同单号的，再恢复自己的：并成一个，轨迹、图片、费用都在；恢复合掉的那张后分开", async () => {
    const h = await order([{ no: T1, stage: "delivered" }, { no: T2 }], { quantity: 2, alloc: true });
    const m = await order([{ no: T1 }], { quantity: 2 });
    const before = await dump();
    await remove(h, h.pkgs[0]!);
    await merge(h, [m]);
    expect(await nosOf(h)).toEqual([T1, T2]);
    const said = await back(h.pkgs[0]!);
    expect(await nosOf(h)).toEqual([T1, T2]);
    expect(said).toEqual([`单子上已经有 ${T1} 这个包裹，并成了一个；以后恢复合掉的那张，会再分开`]);
    expect((await db.select().from(packages).where(eq(packages.trackingNo, T1))).map((p) => p.stage)).toEqual(["delivered"]);
    await nothingLost(3);
    await back(m.id);
    expect(await dump()).toEqual(before);
  });
});

describe("2 合并前就删掉的包裹，合着的时候单独恢复", () => {
  it.each(["留的", "合掉的"] as const)("件数以%s那张为准：先挂在留的单上；恢复合掉的那张，它跟着回去，分配、图片也回去", async (from) => {
    const h = await order([{ no: T1 }], { quantity: 2 });
    const m = await order([{ no: T2, stage: "delivered" }, { no: T3 }], { quantity: 2, alloc: true });
    const before = await dump();
    await remove(m, m.pkgs[0]!);
    await merge(h, [m], from === "留的" ? h : m);
    await back(m.pkgs[0]!);
    expect(await nosOf(h)).toEqual([T1, T2, T3]);
    expect((await unitsOf(h)).filter((u) => u.package_id === m.pkgs[0])).toHaveLength(2);
    await nothingLost(3);
    await back(m.id);
    expect(await dump()).toEqual(before);
  });
  it("又从留的单上删掉一次：恢复合掉的那张，再恢复它，还是回到原来那张", async () => {
    const h = await order([{ no: T1 }]);
    const m = await order([{ no: T2 }, { no: T3 }]);
    const before = await dump();
    await remove(m, m.pkgs[0]!);
    await merge(h, [m]);
    await back(m.pkgs[0]!);
    await remove(h, m.pkgs[0]!);
    await back(m.id);
    await back(m.pkgs[0]!);
    expect(await dump()).toEqual(before);
  });
  it("留的单上也有同一个单号：并成一个；恢复合掉的那张，各回各的", async () => {
    const h = await order([{ no: T2, legs: 2 }]);
    const m = await order([{ no: T2, stage: "delivered" }, { no: T3 }], { alloc: true });
    const before = await dump();
    await remove(m, m.pkgs[0]!);
    await merge(h, [m]);
    await back(m.pkgs[0]!);
    expect(await nosOf(h)).toEqual([T2, T3]);
    await nothingLost(3);
    await back(m.id);
    expect(await dump()).toEqual(before);
  });
  it("隔了两层合并：恢复到哪一层，它就跟到哪一层", async () => {
    const c = await order([{ no: T1 }]);
    const h = await order([]);
    const m = await order([{ no: T2 }, { no: T3 }], { alloc: true });
    const before = await dump();
    await remove(m, m.pkgs[0]!);
    await merge(h, [m]);
    await merge(c, [h]);
    await back(m.pkgs[0]!);
    expect(await nosOf(c)).toEqual([T1, T2, T3]);
    await back(h.id);
    expect([await nosOf(c), await nosOf(h)]).toEqual([[T1], [T2, T3]]);
    await back(m.id);
    expect(await dump()).toEqual(before);
  });
  it("是已取消的、留的单还没包裹：单独恢复会让整单变成已取消，说清先恢复哪张；一起恢复就都回去", async () => {
    const h = await order([], { quantity: 2 });
    const m = await order([{ no: T2, stage: "cancelled", bare: true }, { no: T3, stage: "cancelled", bare: true }]);
    const before = await dump();
    const { orderNo } = await row(m);
    await remove(m, m.pkgs[0]!);
    await merge(h, [m]);
    const r = await restore(m.pkgs[0]!);
    expect(r.failed.map((f) => f.reason)).toEqual([`这个包裹已取消，它原来的那张单合并进来了。单独恢复，整单会变成已取消。先恢复那一张「${CUP}」（${orderNo}），再恢复它`]);
    expect([(await row(h)).status, (await unitsOf(h)).length]).toEqual(["待发货", 2]);
    await back(m.id, m.pkgs[0]!);
    expect(await dump()).toEqual(before);
  });
});

describe("合掉的两张带来过同一个包裹，它从留的单上删掉以后", () => {
  it.each([["b", "c"], ["c", "b"]] as const)("先恢复 %s 再恢复 %s，最后恢复它：回原来那张，不留在留的单上", async (first, second) => {
    const h = await order([{ no: T1 }]);
    const b = await order([{ no: T2 }, { no: T3, bare: true }]);
    const c = await order([{ no: T3, bare: true }]);
    const other = await order([], { no: "250-9310009-1000009" });
    await db.insert(orderPackages).values({ orderId: other.id, packageId: b.pkgs[1]! });
    await db.update(packages).set({ latestSummary: null }).where(eq(packages.trackingNo, T3));
    await refreshOrderStatus(db, other.id);
    const before = await dump();
    await merge(h, [b, c]);
    expect(await boxesOf(h)).toEqual([h.pkgs[0], ...b.pkgs]);
    await remove(h, b.pkgs[1]!);
    const x = { b, c };
    await back(x[first].id);
    await back(x[second].id);
    await back(b.pkgs[1]!);
    expect(await dump()).toEqual(before);
  });
});

describe("3 恢复以后合并键不空着", () => {
  it("合掉的占用时恢复的那张先空着；键让出来了就补回去", async () => {
    const a = await order();
    const h = await order();
    const m = await order();
    const before = await dump();
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: a.id }] });
    await merge(h, [m]);
    expect((await row(h)).mergeKey).toBe(KEY);
    await back(a.id);
    expect([(await row(a)).mergeKey, (await row(h)).mergeKey], "真的撞上了才空着").toEqual([null, KEY]);
    await back(m.id);
    expect([(await row(a)).mergeKey, (await row(h)).mergeKey]).toEqual([KEY, `Amazon.co.jp｜${NOS[1]}`]);
    expect(await dump()).toEqual(before);
  });
  it("空着的时候又被合进去：恢复后也补得回来", async () => {
    const a = await order();
    const h = await order();
    const m = await order();
    const before = await dump();
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: a.id }] });
    await merge(h, [m]);
    await back(a.id);
    await merge(h, [a]);
    await back(a.id);
    await back(m.id);
    expect(await dump()).toEqual(before);
  });
  it("空着的时候人改过订单号：不拿旧的键盖上去", async () => {
    const a = await order();
    const h = await order();
    const m = await order();
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: a.id }] });
    await merge(h, [m]);
    await back(a.id);
    await db.update(orders).set({ orderNo: "250-9310008-1000008", mergeKey: null }).where(eq(orders.id, a.id));
    await back(m.id);
    expect((await row(a)).mergeKey).not.toBe(KEY);
  });
});

describe("4 本来已取消的单，恢复后还是已取消", () => {
  it.each(["删掉", "永久删除"] as const)("留的那张已取消、合并后它那个包裹被%s，再恢复合掉的：还是已取消，不多出件", async (how) => {
    const h = await order([{ no: T1, stage: "cancelled" }], { quantity: 2 });
    const m = await order([{ no: T2 }]);
    const before = await dump();
    expect([(await row(h)).status, (await unitsOf(h)).length]).toEqual(["已取消", 0]);
    await merge(h, [m]);
    await remove(h, h.pkgs[0]!);
    if (how === "永久删除") await ok("POST", "/api/trash/purge", { ids: (await trashed(h.pkgs[0]!)).map((r) => r.id) });
    await back(m.id);
    expect([(await row(h)).status, (await unitsOf(h)).length, (await row(m)).status, (await unitsOf(m)).length]).toEqual(["已取消", 0, "运输中", 1]);
    if (how === "永久删除") return;
    await back(h.pkgs[0]!);
    expect(await dump()).toEqual(before);
  });
  it("合掉的那张已取消，包裹跟到留的单上以后被删了：恢复它，还是已取消", async () => {
    const h = await order([{ no: T1, stage: "cancelled" }]);
    const m = await order([{ no: T2, stage: "cancelled" }], { quantity: 3 });
    const before = await dump();
    await merge(h, [m]);
    expect(await nosOf(h)).toEqual([T1, T2]);
    await remove(h, m.pkgs[0]!);
    await back(m.id);
    expect([(await row(m)).status, (await unitsOf(m)).length]).toEqual(["已取消", 0]);
    await back(m.pkgs[0]!);
    expect(await dump()).toEqual(before);
  });
  it("v3.7.0 合掉的（没记原来的状态）：看最近删除里它自己的包裹，都是已取消的就还是已取消", async () => {
    const h = await order([{ no: T1, stage: "cancelled" }], { quantity: 2 });
    const m = await order([{ no: T2 }]);
    await merge(h, [m]);
    await db.update(deletedShipments).set({ payload: sql`${deletedShipments.payload} #- '{merged,0,keepStatus}'` });
    await remove(h, h.pkgs[0]!);
    await back(m.id);
    expect([(await row(h)).status, (await unitsOf(h)).length]).toEqual(["已取消", 0]);
  });
  it("没取消的单包裹被删了，照旧是待发货", async () => {
    const h = await order([{ no: T1 }], { quantity: 2 });
    const m = await order([{ no: T2 }]);
    await merge(h, [m]);
    await remove(h, h.pkgs[0]!);
    await back(m.id);
    expect([(await row(h)).status, (await unitsOf(h)).length]).toEqual(["待发货", 2]);
  });
});

/** 来一封信，真的处理一遍 */
async function mail(kind: "确认" | "发货", quantity: number, o: { track?: string; total?: number } = {}) {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: kind === "确认" ? "已订购：“DEMO”" : "已发货：“DEMO”", sender: kind === "确认" ? "auto-confirm@amazon.co.jp" : "shipment-tracking@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${NO}\n* ${CUP}\n数量: ${quantity}\n1000 JPY\n\n${o.track ? `运单号: ${o.track}\n` : ""}${o.total ? `总价 ${o.total} JPY\n` : ""}`,
  });
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, r.record.id));
  expect(await processSourceRecord(db, r.record.id)).toMatchObject({ ok: true });
}
const amounts = async (...list: Made[]) => (await Promise.all(list.map(row))).map((o) => (o.amount == null ? null : Number(o.amount)));

describe("5 合着时来了整单的确认信，再恢复：各回各的，比整单少的说一声", () => {
  const typed = (o: Made) => db.insert(auditLogs).values({ actor: "mail_job", action: "order.create", objectType: "order", objectId: o.id, summary: "建单" });
  const pair = async (h: string | null, m: string | null) => {
    const list = [await order([{ no: T1, bare: true }], { amount: h }), await order([{ no: T2, bare: true }], { amount: m })] as const;
    for (const o of list) await typed(o);
    await merge(list[0], [list[1]]);
    await mail("确认", 2, { total: 2000 });
    expect(await amounts(list[0])).toEqual([2000]);
    return list;
  };
  it("两张本来都空着：退回空着，提示整单是多少", async () => {
    const [h, m] = await pair(null, null);
    expect(await back(m.id)).toEqual(["合着时来的确认信，整单是 2000 JPY；现在同一个订单号的几张都没有金额，请分别填上"]);
    expect(await amounts(h, m)).toEqual([null, null]);
  });
  it.each([["1000", "600", [1000, 600], "1600"], ["1000", null, [1000, null], "1000"], [null, "1000", [null, 1000], "1000"]] as const)("留的 %s、合掉的 %s：各退各的，加起来比整单少，恢复时说一声", async (a, b, want, sum) => {
    const [h, m] = await pair(a, b);
    expect(await back(m.id)).toEqual([`合着时来的确认信，整单是 2000 JPY；现在同一个订单号的几张加起来是 ${sum} JPY，少 ${2000 - Number(sum)} JPY，请核对金额`]);
    expect(await amounts(h, m)).toEqual(want);
  });
  it("加起来不少的不提示：两张本来就各记了整单", async () => {
    const [h, m] = await pair("1500", "2000");
    expect(await back(m.id)).toEqual([]);
    expect(await amounts(h, m)).toEqual([1500, 2000]);
  });
});

describe("6 合着时来过信、那个包裹又永久删除了，再恢复合掉的那张", () => {
  it.each(["永久删除", "到期自动清"] as const)("%s：信跟着单号回到原来那张，「按邮件核对」不建议多记一件", async (how) => {
    const h = await order([{ no: T1, bare: true }]);
    const m = await order([{ no: T2, bare: true }]);
    await mail("发货", 1, { track: T1 });
    await merge(h, [m]);
    await mail("发货", 1, { track: T2 });
    await remove(h, m.pkgs[0]!);
    if (how === "永久删除") await ok("POST", "/api/trash/purge", { ids: (await trashed(m.pkgs[0]!)).map((r) => r.id) });
    else {
      await db.update(deletedShipments).set({ purgeAt: AT(1) }).where(eq(deletedShipments.packageId, m.pkgs[0]!));
      await purgeExpiredTrash(db, AT(2));
    }
    await back(m.id);
    expect((await ok("GET", "/api/stock/mail-check")).fixes).toEqual([]);
    const [last] = await rowsOf<{ o: string }>("select process_result->>'orderId' as o from source_records order by received_at desc limit 1");
    expect(last!.o).toBe(m.id);
  });
});

describe("7 包裹还在最近删除里，单子恢复过、又合进来了", () => {
  it("两张合掉的单共用一个包裹：最后都恢复，包裹还挂着两张", async () => {
    const h = await order([{ no: T2 }]);
    const m = await order([{ no: T1 }], { alloc: true });
    const c = await order([]);
    await db.insert(orderPackages).values({ orderId: c.id, packageId: m.pkgs[0]! });
    await refreshOrderStatus(db, c.id);
    const before = await dump();
    await merge(h, [m, c]);
    await remove(h, m.pkgs[0]!);
    expect(await back(m.id)).toEqual([expect.stringContaining("还在最近删除里")]);
    await merge(h, [m]);
    await back(m.pkgs[0]!);
    await back(m.id);
    await back(c.id);
    expect(await dump()).toEqual(before);
  });
});
