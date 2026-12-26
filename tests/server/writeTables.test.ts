/**
 * 按表记的写入计数（server/db/writeEpoch.ts）、按表记住结果（keep.ts）、整张表取数（jsonRows.ts）。
 * 关键是宁可多算：改到的表一定要动，认不出来的当成都改了。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { jsonRows } from "../../server/db/jsonRows.ts";
import { keep } from "../../server/db/keep.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orders, stockUnits, tags, tasks } from "../../server/db/schema.ts";
import { CASCADES, onlyReads, tablesEpoch, tablesWritten } from "../../server/db/writeEpoch.ts";
import { ensureStock, reconcileStats, STOCK_TABLES } from "../../server/services/stock/reconcile.ts";
import { loadStock, VIEW_TABLES } from "../../server/services/stock/view.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 90_000);
afterAll(() => client.close());

const rowsOf = async (q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: Record<string, string>[] }).rows;
/** 跑完以后，这几张表里哪几张的计数动了 */
async function moved(names: string[], run: () => Promise<unknown>) {
  const before = names.map((n) => tablesEpoch(db, [n]));
  await run();
  return names.filter((n, i) => tablesEpoch(db, [n]) !== before[i]);
}
const WATCH = ["orders", "order_items", "stock_units", "stock_moves", "tasks", "tags"];
const order = (n: number) => ({ platform: "DemoShop", status: "运输中", mergeKey: `w${n}` });

describe("从语句里认改了哪几张表", () => {
  it.each<[string, string[] | null]>([
    ["select * from orders", []],
    ["SELECT 1 FROM orders FOR UPDATE", []],
    ["savepoint sp1", []],
    ["rollback to savepoint sp1", []],
    ['insert into "tasks" ("title") values ($1)', ["tasks"]],
    ['insert into "tags" ("name") values ($1) on conflict ("name") do update set "name" = $2', ["tags"]],
    ["  /* 说明 */ UPDATE stock_units u SET received_at = NULL WHERE u.id IN (SELECT id FROM events)", ["stock_units"]],
    ['UPDATE ONLY "public"."orders" SET status = 1', ["orders"]],
    ["with gone as (delete from sale_lines returning *) insert into audit_logs select * from gone", ["sale_lines", "audit_logs"]],
    ["with x as (select id from orders for update) update packages set stage = 'x' from x", ["packages"]],
    ["delete from sales where id = $1", ["sales", "sale_lines"]],
    // 认不出来的，当成每张表都改了
    ["with x as (select 1) select * from x", null],
    ["insert into somewhere_else values (1)", null],
    ["truncate orders", null],
    ["alter table orders add column x int", null],
    ["do $$ begin delete from orders; end $$", null],
    ["", null],
  ])("%s", (text, tables) => {
    expect(tablesWritten(text)).toEqual(tables);
  });

  it("删一张单，跟着删掉的、清掉一列的都算上，隔几层也算", () => {
    expect(new Set(tablesWritten("DELETE FROM orders WHERE id = $1"))).toEqual(new Set([
      "orders", "order_items", "order_packages", "order_categories", "order_tags", "notion_mirrors", "media_images", "order_item_allocations", "stock_units", "stock_moves",
    ]));
    // 前面已经写到件了，删单照样要算到流水
    expect(tablesWritten("with a as (update stock_units set seq = 1) delete from orders")).toContain("stock_moves");
  });

  it("CASCADES 和库里的外键一样；触发器只往 order_list_changes 记", async () => {
    const live: Record<string, string[]> = {};
    for (const r of await rowsOf(`SELECT DISTINCT confrelid::regclass::text AS p, conrelid::regclass::text AS c FROM pg_constraint WHERE contype = 'f' AND confdeltype NOT IN ('a', 'r') ORDER BY 1, 2`)) (live[r.p!] ??= []).push(r.c!);
    expect(live).toEqual(CASCADES);
    expect(await rowsOf(`SELECT conname FROM pg_constraint WHERE contype = 'f' AND confupdtype NOT IN ('a', 'r')`)).toEqual([]);
    for (const { src } of await rowsOf(`SELECT DISTINCT p.prosrc AS src FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal`)) expect(tablesWritten(`with x as (${src}`)).toEqual(["order_list_changes"]);
    expect(await rowsOf(`SELECT viewname FROM pg_views WHERE schemaname = 'public'`)).toEqual([]);
  });
});

describe("哪张表写了，哪张的计数才动", () => {
  it("一条语句", async () => {
    expect(await moved(WATCH, () => db.insert(tasks).values({ type: "manual", title: "DEMO" }))).toEqual(["tasks"]);
    expect(await moved(WATCH, () => db.insert(orders).values(order(1)))).toEqual(["orders"]);
    expect(await moved(WATCH, () => db.select().from(orders))).toEqual([]);
    expect(await moved(WATCH, () => client.exec("select 1"))).toEqual(WATCH);
  });

  it("事务里写到的才动，只读的事务不动；退回了、写失败了也动", async () => {
    expect(await moved(WATCH, () => db.transaction(async (tx) => { await tx.select().from(orders); await tx.insert(tags).values({ name: "DEMO", nameKey: "demo" }); }))).toEqual(["tags"]);
    expect(await moved(WATCH, () => db.transaction((tx) => tx.select().from(orders)))).toEqual([]);
    expect(await moved(WATCH, () => db.transaction(async (tx) => { await tx.transaction((inner) => inner.insert(tasks).values({ type: "manual", title: "DEMO" })); }))).toEqual(["tasks"]);
    expect(await moved(WATCH, () => db.transaction(async (tx) => { await tx.delete(orders); throw new Error("不要了"); }).catch(() => {}))).toEqual(["orders", "order_items", "stock_units", "stock_moves"]);
    expect(await moved(WATCH, () => db.insert(tags).values({ name: "DEMO", nameKey: "demo" }).then(() => {}, () => {}))).toEqual(["tags"]);
  });

  it("写到一半开始的读不会被记住：事务里一写就动，做完再动一次", async () => {
    const seen: (number | null)[] = [tablesEpoch(db, ["tags"])];
    await db.transaction(async (tx) => {
      await tx.update(tags).set({ color: "sky" });
      seen.push(tablesEpoch(db, ["tags"]));
    });
    seen.push(tablesEpoch(db, ["tags"]));
    expect(new Set(seen).size).toBe(3);
  });

  it("没登记过的库、事务里的 tx 没有计数；表名写错了、按触发器写的表记，都报错", async () => {
    expect(tablesEpoch({}, ["orders"])).toBeNull();
    await db.transaction(async (tx) => void expect(tablesEpoch(tx, ["orders"])).toBeNull());
    expect(() => tablesEpoch(db, ["order"])).toThrow("order");
    expect(() => tablesEpoch(db, ["order_list_changes"])).toThrow("order_list_changes");
  });
});

describe("keep", () => {
  it("用到的表没写就给上次那份，写了、stamp 变了才重读；一起来的只查一次", async () => {
    let n = 0;
    const read = (stamp?: string) => keep(db, "k", ["tags"], async () => ++n, stamp);
    expect(await Promise.all([read(), read(), read()])).toEqual([1, 1, 1]);
    await db.insert(tasks).values({ type: "manual", title: "DEMO" });
    expect(await read()).toBe(1);
    await db.update(tags).set({ color: "rose" });
    expect(await read()).toBe(2);
    expect(await read("明天")).toBe(3);
  });

  it("记住的是结果，不是那条查询", async () => {
    const read = () => keep(db, "rows", ["tags"], () => db.select().from(tags));
    expect(await read()).toBe(await read());
  });

  it("出错的不记；读的时候有人写，下次重读", async () => {
    let n = 0;
    const read = () => keep(db, "late", ["tags"], async () => {
      if (++n === 1) throw new Error("断了");
      if (n === 2) await db.update(tags).set({ color: "teal" });
      return n;
    });
    await expect(read()).rejects.toThrow("断了");
    expect([await read(), await read(), await read()]).toEqual([2, 3, 3]);
  });

  it("多看了一张没写上的表，跑测试时报错；里面套着的也算", async () => {
    await expect(onlyReads(["orders"], () => db.select().from(tags).then(() => 1))).rejects.toThrow("tags");
    const inner = () => keep(db, "inner", ["tags"], async () => 1);
    await inner();
    await expect(keep(db, "outer", ["orders"], inner)).rejects.toThrow("tags");
    expect(await keep(db, "outer", ["orders", "tags"], inner)).toBe(1);
  });
});

it("jsonRows 取出来的和 select 一样", async () => {
  expect(await jsonRows(db, stockUnits, { id: stockUnits.id })).toEqual([]);
  const [o] = await db.insert(orders).values({ ...order(2), amount: "1200.50", fieldLocks: { amount: { locked: true } }, orderNo: '引号"反斜杠\\ 换行\n表情🚚' }).returning({ id: orders.id });
  await db.execute(sql`UPDATE orders SET ordered_at = '2026-03-29 01:59:59.999999+09', created_at = '1999-12-31 23:59:59.0005+00' WHERE id = ${o!.id}`);
  await db.insert(orderItems).values([{ orderId: o!.id, name: "DEMO", quantity: 2, unitPrice: "0.10", raw: { apart: true, 深: [1, null] } }, { orderId: o!.id, name: "DEMO 空的" }]);
  const some = { id: orders.id, orderNo: orders.orderNo, amount: orders.amount, fxRate: orders.fxRate, orderedAt: orders.orderedAt, createdAt: orders.createdAt, locks: orders.fieldLocks, v: orders.rowVersion };
  expect(await jsonRows(db, orders, some, { orderBy: asc(orders.id) })).toEqual(await db.select(some).from(orders).orderBy(asc(orders.id)));
  const item = { id: orderItems.id, unitPrice: orderItems.unitPrice, cancelled: orderItems.cancelled, raw: orderItems.raw };
  const where = eq(orderItems.orderId, o!.id);
  expect(await jsonRows(db, orderItems, item, { where, orderBy: asc(orderItems.id) })).toEqual(await db.select(item).from(orderItems).where(where).orderBy(asc(orderItems.id)));
});

it("写待办、标签、邮件记录不用重对账，也不重拼；写了单才对", async () => {
  await ensureStock(db);
  const first = await loadStock(db);
  const runs = reconcileStats.runs;
  await db.insert(tasks).values({ type: "manual", title: "DEMO" });
  await db.update(tags).set({ color: "sky" });
  await db.execute(sql`INSERT INTO audit_logs (actor, action, summary) VALUES ('demo', 'x', 'DEMO')`);
  expect(await loadStock(db)).toBe(first);
  await db.execute(sql`INSERT INTO source_records (source, external_id, received_at, dedupe_key) VALUES ('mail', 'DEMO', now(), 'DEMO')`);
  // 转运商从邮件标题里认，所以总表要重拼，账不用重对
  expect(await loadStock(db)).not.toBe(first);
  expect(reconcileStats.runs).toBe(runs);
  await db.update(orderItems).set({ quantity: 3 }).where(eq(orderItems.name, "DEMO"));
  expect((await loadStock(db)).units.filter((u) => u.name === "DEMO")).toHaveLength(3);
  expect(reconcileStats.runs).toBeGreaterThan(runs);
  expect([...STOCK_TABLES].filter((t) => ["tasks", "tags", "audit_logs", "source_records"].includes(t))).toEqual([]);
  expect(VIEW_TABLES).not.toContain("audit_logs");
});

describe("没人写东西，只是时间到了", () => {
  afterEach(() => void vi.useRealTimers());
  const at = (iso: string) => vi.setSystemTime(new Date(iso));

  it("发货满 10 天那一刻转已实现，不用等下一次写入，也不用等跨天", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2026-12-20T02:00:00Z");
    const [unit] = (await loadStock(db)).units.filter((u) => u.name === "DEMO");
    const [sale] = (await db.execute(sql`INSERT INTO sales (sold_at, price, shipped_at, status, source) VALUES ('2026-12-09', '100', '2026-12-10T04:00:00.5Z', 'expected', 'manual') RETURNING id`) as unknown as { rows: { id: string }[] }).rows;
    await db.execute(sql`INSERT INTO sale_lines (sale_id, stock_unit_id) VALUES (${sale!.id}, ${unit!.id})`);
    const status = async () => (await loadStock(db)).sales.find((s) => s.id === sale!.id)!.status;
    expect(await status()).toBe("expected");
    at("2026-12-20T04:00:00.4Z");
    const runs = reconcileStats.runs;
    expect(await status()).toBe("expected");
    expect(reconcileStats.runs).toBe(runs);
    at("2026-12-20T04:00:00.6Z");
    expect(await status()).toBe("realized");
  });

  it("写着以后时间的轨迹，到时间才算最后轨迹", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2026-12-21T02:00:00Z");
    const line = (await db.select({ id: orderItems.id, orderId: orderItems.orderId }).from(orderItems).where(eq(orderItems.name, "DEMO")))[0]!;
    const pkg = "00000000-0000-4000-a000-00000000d001";
    await db.execute(sql`INSERT INTO packages (id, carrier, tracking_no, stage) VALUES (${pkg}, 'DHL', 'DEMO0001', 'in_transit')`);
    await db.execute(sql`INSERT INTO order_packages (order_id, package_id) VALUES (${line.orderId}, ${pkg})`);
    await db.execute(sql`INSERT INTO events (object_type, object_id, occurred_at, received_at, summary) VALUES ('package', ${pkg}, '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z', 'DEMO 一'), ('package', ${pkg}, '2026-12-21T08:00:00Z', '2026-12-21T00:00:00Z', 'DEMO 二')`);
    const last = async () => (await loadStock(db)).units.find((u) => u.packageId === pkg)!.packages[0]!.lastEventAt;
    expect(await last()).toBe("2026-12-20T00:00:00.000Z");
    // 比现在晚 1 小时以内的就算（FUTURE_GRACE_MS）
    at("2026-12-21T06:59:00Z");
    expect(await last()).toBe("2026-12-20T00:00:00.000Z");
    at("2026-12-21T07:00:01Z");
    expect(await last()).toBe("2026-12-21T08:00:00.000Z");
  });

  it("到了第二天重拼", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2026-12-22T15:59:00Z");
    const today = await loadStock(db);
    at("2026-12-22T16:01:00Z");
    expect([today.day, (await loadStock(db)).day]).toEqual(["2026-12-22", "2026-12-23"]);
  });
});
