/** v3.7 数据整理：只数个数，各项和各自的窗口对得上（全是编的数据）。 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orders, reviewItems, sourceRecords } from "../../server/db/schema.ts";
import type { TidyItem } from "../../shared/domain/tidy.ts";
import { CATEGORY_FILTER_TODO, categoryOptions, matchesShipmentCategory, type CategoriesData } from "../../src/lib/categoriesApi.ts";
import type { ApiOrder } from "../../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../../src/lib/serverOrders.ts";
import { call } from "./googleFake.ts";

/** 只让「转运费用」这一项出错；几张表是几项共用的，弄坏表会连累别的 */
const broken = vi.hoisted(() => ({ fee: false }));
vi.mock("../../server/services/forwarderFees.ts", async (load) => {
  const real = await load<typeof import("../../server/services/forwarderFees.ts")>();
  return { ...real, forwarderFees: (...a: Parameters<typeof real.forwarderFees>) => (broken.fee ? Promise.reject(new Error("demo")) : real.forwarderFees(...a)) };
});

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const tidy = async () => (await call(db, "GET", "/api/tidy")).json.items as TidyItem[];

it("什么都没有时是空的；件数多记几件、没价格、没分类、待核实都数得对，改好就少一项", async () => {
  expect(await tidy()).toEqual([]);
  const no = "250-0000001-0000001";
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: no }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 保温杯 480ml", quantity: 7 });
  await db.insert(auditLogs).values({ actor: "mail_job", action: "order.create", objectType: "order", objectId: o!.id, summary: "建单" });
  await db.insert(sourceRecords).values({
    source: "qq_mail", externalId: "m1", receivedAt: new Date(), subject: "已订购", sender: "auto-confirm@amazon.co.jp", classification: "order", dedupeKey: "m1",
    rawText: `订单编号\n${no}\n\n* DEMO 保温杯 480ml\n  数量: 1\n  3000 JPY\n\n总价\n3000 JPY\n`, processResult: { action: "order_created", orderId: o!.id },
  } as never);
  await db.insert(reviewItems).values({ reason: "missing_keys", proposed: {} } as never);
  expect(await tidy()).toEqual([
    { kind: "mail", total: 1, extra: 6 }, { kind: "price", total: 1 }, { kind: "category", total: 1 }, { kind: "review", total: 1 },
  ]);
  await call(db, "POST", "/api/stock/mail-check", { apply: [o!.id] });
  expect((await tidy()).map((i) => i.kind)).toEqual(["category", "review"]);
});

it("重复的单：数多出来几张，分开买的不算多；合完就少一项", async () => {
  const no = "250-0000002-0000002";
  const add = async (name: string, amount: string | null, actor: string, tag: string) => {
    const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `${tag}${no}`, amount, currency: amount && "JPY" }).returning();
    await db.insert(orderItems).values({ orderId: o!.id, name, quantity: 1 });
    await db.insert(auditLogs).values({ actor, action: "order.create", objectType: "order", objectId: o!.id, summary: "建单" });
    return o!.id;
  };
  const cup = await add("DEMO 保温杯 480ml", "3000", "user", "");
  const lamp = await add("DEMO 台灯 白色", "5200", "user", "订单编号 ");
  const dup = async () => (await tidy()).find((i) => i.kind === "dup");
  expect(await dup()).toEqual({ kind: "dup", total: 1 });
  const mail = await add("DEMO 保温杯 480ml", null, "mail_job", "Order ");
  expect(await dup()).toEqual({ kind: "dup", total: 1, extra: 1 });
  const r = await call(db, "POST", "/api/orders/merge", { keepId: cup, dropIds: [mail], separateIds: [lamp] });
  expect(r.json).toMatchObject({ ok: true, merged: 1 });
  expect(await dup()).toBeUndefined();
});

it("没有分类：数出来的个数，和点「去分类」在清单里看到的单一张不差", async () => {
  const add = async (name: string, status = "运输中") => {
    const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: name, status, amount: "1", currency: "CNY" }).returning();
    await db.insert(orderItems).values({ orderId: o!.id, name, quantity: 1 });
    return o!.id;
  };
  const a = await add("DEMO-000001");
  const b = await add("DEMO-000002");
  await add("DEMO-000003", "已取消");
  const d = await add("DEMO-000004");
  // 一单两个包裹：清单里两票，算一单
  for (const trackingNo of ["JD9320000001", "JD9320000002"]) await call(db, "POST", `/api/orders/${b}/packages`, { trackingNo, carrier: "京东" });
  const top = (await call(db, "POST", "/api/categories", { name: "DEMO 一级" })).json.category.id;
  const leaf = (await call(db, "POST", "/api/categories", { name: "DEMO 二级", parentId: top })).json.category.id;

  const check = async (want: string[]) => {
    const cats = (await call(db, "GET", "/api/categories")).json as CategoriesData;
    const cards = ((await call(db, "GET", "/api/orders?view=board")).json.orders as ApiOrder[]).flatMap((o) => apiOrderToShipments(o));
    const leftOut = new Set(cats.leftOut);
    const seen = cards.filter((s) => matchesShipmentCategory(s, CATEGORY_FILTER_TODO, cats.categories, leftOut)).map((s) => s.serverOrderId!);
    expect([...new Set(seen)].sort()).toEqual([...want].sort());
    expect(categoryOptions(cards, cats.categories, CATEGORY_FILTER_TODO, leftOut).todo).toBe(want.length);
    expect(cats.uncategorized).toBe(want.length);
    expect((await tidy()).find((i) => i.kind === "category")?.total ?? 0).toBe(want.length);
    return { cards: seen.length, leftOut: cats.leftOut };
  };
  expect(await check([a, b, d])).toEqual({ cards: 4, leftOut: [] });
  await call(db, "POST", "/api/categories/apply", { orderIds: [a], categoryId: null });
  expect((await check([b, d])).leftOut).toEqual([a]);
  await call(db, "POST", "/api/categories/apply", { orderIds: [b], categoryId: leaf });
  await call(db, "POST", `/api/orders/${d}/cancel`, {});
  await check([]);
  // 原来设成未分类的，后来又归了类：不再列在名单里
  await call(db, "POST", "/api/categories/apply", { orderIds: [a], categoryId: leaf });
  expect((await check([])).leftOut).toEqual([]);
});

it("有一项数不出来：说清楚是哪一项，别的照常；好了以后马上数得出", async () => {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: "DEMO-000009", amount: "1", currency: "CNY" }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 杯子", quantity: 1 });
  await db.insert(reviewItems).values({ reason: "missing_keys", proposed: {} } as never);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  broken.fee = true;
  expect((await call(db, "GET", "/api/tidy")).json).toEqual({ ok: true, items: [{ kind: "category", total: 1 }, { kind: "review", total: 1 }], missed: ["fee"] });
  expect(log.mock.calls.flat().join()).toContain("fee 没数出来");
  broken.fee = false;
  log.mockRestore();
  expect((await call(db, "GET", "/api/tidy")).json).toEqual({ ok: true, items: [{ kind: "category", total: 1 }, { kind: "review", total: 1 }], missed: [] });
});
