/**
 * 信里只写了哪家在送，没写单号（v3.14.0）：平常都当成单上已有的那个包裹。
 * 原来那个早就在路上了，又来一封「发货了」，说的不会是它：另建一个等填单号。说不准的照旧，不多建。
 * 单号、商品、信全是编的；信的日子照今天往前算，旧信不建包裹。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, orderItems, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { confirmOrderFulfillment, correctPackageStage, createOrder, unlinkPackageFromOrder } from "../../server/services/orders.ts";
import { mergeOrders } from "../../server/services/orders/merge.ts";
import { setPackageTracking } from "../../server/services/packageLegs.ts";
import { listReviewItems, resolveReviewItem } from "../../server/services/reviewItems.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, events, consolidations, cost_entries, stock_units, sales, review_items, deleted_shipments CASCADE"));
afterEach(() => void vi.unstubAllEnvs());

const NO = "250-9630001-1000001";
const [T1, T2, T3] = ["1Z9630000000000001", "1Z9630000000000002", "1Z9630000000000003"] as const;
const [CUP, LAMP, BOX] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"] as const;
const DAY = 24 * 3_600_000;
const SHOP = "shipment-tracking@amazon.co.jp";
const at = (ago: number) => new Date(Date.now() - ago * DAY);
type Kind = "发货" | "派送" | "签收";
const SUBJECT: Record<Kind, string> = { 发货: "您的订单已发货", 派送: "您的订单正在配送中", 签收: "您的订单已送达" };

/** 只写了哪家在送的信。ago：几天前来的 */
async function letter(kind: Kind, ago: number, o: { no?: string; carrier?: string; items?: string[]; from?: string; source?: string; subject?: string; orderNo?: string } = {}) {
  const { record } = await upsertSourceRecord(db, {
    source: o.source ?? "qq_mail", externalId: `again${++n}`, receivedAt: at(ago), subject: o.subject ?? SUBJECT[kind], sender: o.from ?? SHOP,
    rawText: `amazon.co.jp\n订单编号 ${o.orderNo ?? NO}\nCarrier: ${o.carrier ?? "UPS"}\n${o.no ? `Tracking number: ${o.no}\n` : ""}${(o.items ?? []).map((i) => `* ${i}\n数量: 1\n900 JPY\n`).join("")}`,
  });
  const done = await processSourceRecord(db, record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return record.id;
}
const again = async (id: string) => {
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, id));
  expect(await processSourceRecord(db, id)).toMatchObject({ ok: true });
};
const add = async (items: string[], more: object = {}, orderNo: string = NO) => (await createOrder(db, { platform: "Amazon.co.jp", orderNo, items: items.map((name) => ({ name, quantity: 1 })), actor: "user", ...more })).order!.id;
const orderId = async () => (await db.select({ id: orders.id }).from(orders).where(eq(orders.orderNo, NO)))[0]!.id;
const boxes = async () => db.select({ id: packages.id, no: packages.trackingNo, carrier: packages.carrier, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).innerJoin(orders, eq(orders.id, orderPackages.orderId)).where(eq(orders.orderNo, NO)).orderBy(asc(orderPackages.createdAt));
const numbers = async () => (await boxes()).map((b) => b.no ?? "待填");
/** 轨迹：几天前开始走的 */
const moving = async (box: number, ago: number) => db.insert(events).values({ objectType: "package", objectId: (await boxes())[box]!.id, occurredAt: at(ago), summary: "DEMO 已揽收", rawText: "DEMO 已揽收", fingerprint: `again${++n}`, eventType: "track_poll" });
const fill = async (box: number, trackingNo: string) => expect(await setPackageTracking(db, (await boxes())[box]!.id, { trackingNo, actor: "user" })).toMatchObject({ ok: true });

/** 买了几样；第一箱 6 天前发的，人填了单号，5 天半以前就在路上了 */
async function first(items: string[] = [CUP, LAMP]) {
  await add(items);
  await letter("发货", 6);
  await fill(0, T1);
  await moving(0, 5.5);
  expect(await numbers()).toEqual([T1]);
}

describe("又发了一箱", () => {
  it("原来那个早就在路上了，又来一封发货信：另建一个等填单号", async () => {
    await first();
    await letter("发货", 2);
    expect(await boxes()).toMatchObject([{ no: T1, carrier: "UPS", stage: "in_transit" }, { no: null, carrier: "UPS", stage: "in_transit" }]);
  });

  it("以后的派送、签收信不再多建；带着新单号的信，填进等着的这个", async () => {
    await first();
    await letter("发货", 2);
    await letter("派送", 1.5);
    await letter("签收", 1.4);
    expect(await numbers()).toEqual([T1, "待填"]);
    await letter("派送", 1, { no: T2 });
    expect(await numbers()).toEqual([T1, T2]);
  });

  it("头一封写着单号、第二封没写，也一样", async () => {
    await add([CUP, LAMP]);
    await letter("发货", 6, { no: T1 });
    await moving(0, 5.5);
    await letter("发货", 2);
    expect(await numbers()).toEqual([T1, "待填"]);
  });

  it("第二箱也在路上了，又来一封：第三箱", async () => {
    await first([CUP, LAMP, BOX]);
    await letter("发货", 4);
    await fill(1, T2);
    await moving(1, 3.5);
    await letter("发货", 1);
    expect(await numbers()).toEqual([T1, T2, "待填"]);
  });

  it("同一封再读一遍不多建；人删掉了，再读也不建回来", async () => {
    await first();
    const id = await letter("发货", 2);
    await again(id);
    expect(await numbers()).toEqual([T1, "待填"]);
    expect(await unlinkPackageFromOrder(db, await orderId(), (await boxes())[1]!.id)).toMatchObject({ ok: true });
    await again(id);
    expect(await numbers()).toEqual([T1]);
  });

  it("进了核实队列、人点了是这一单：一样认", async () => {
    await first();
    vi.stubEnv("MAIL_TRUSTED_SENDERS", "example.com");
    await letter("发货", 2);
    expect(await numbers()).toEqual([T1]);
    const [item] = await listReviewItems(db, { status: "open" });
    const done = await resolveReviewItem(db, item!.id, { action: "link_existing", targetOrderId: await orderId(), actor: "user" });
    expect(done).toMatchObject({ ok: true, said: expect.stringContaining("等你填单号") });
    expect(await numbers()).toEqual([T1, "待填"]);
  });
});

describe("说不准的照旧，不多建", () => {
  it.each<[string, () => Promise<unknown>]>([
    ["原来那个还没单号，看不出走没走", async () => (await add([CUP, LAMP]), await letter("发货", 6), await letter("发货", 2))],
    ["有单号，还没有轨迹", async () => (await add([CUP, LAMP]), await letter("发货", 6), await fill(0, T1), await letter("发货", 2))],
    ["轨迹是这封信来了以后才有的", async () => (await add([CUP, LAMP]), await letter("发货", 6), await fill(0, T1), await moving(0, 1.8), await letter("发货", 2))],
    ["轨迹只早半天：信晚一点到很平常", async () => (await add([CUP, LAMP]), await letter("发货", 6), await fill(0, T1), await moving(0, 2.5), await letter("发货", 2))],
    ["只买了一件", async () => (await first([CUP]), await letter("发货", 2))],
    ["买的都分好在原来那个里面", async () => {
      await first();
      const items = await db.select().from(orderItems);
      await replaceOrderAllocations(db, await orderId(), { allocations: await Promise.all(items.map(async (i) => ({ orderItemId: i.id, packageId: (await boxes())[0]!.id, quantity: 1 }))), actor: "user" });
      await letter("发货", 2);
    }],
    ["信里写的那样早就在原来那个里面：又发一遍的", async () => {
      await first();
      const cup = (await db.select().from(orderItems)).find((i) => i.name === CUP)!;
      await replaceOrderAllocations(db, await orderId(), { allocations: [{ orderItemId: cup.id, packageId: (await boxes())[0]!.id, quantity: 1 }], actor: "user" });
      await letter("发货", 2, { items: [CUP] });
    }],
    ["包裹是人先录的，这才来头一封发货信", async () => (await add([CUP, LAMP], { package: { carrier: "UPS", trackingNo: T1 } }), await moving(0, 5.5), await letter("发货", 2))],
    ["以前那封发货信是别人发的", async () => (await add([CUP, LAMP]), await letter("发货", 6, { from: "notice@demo-seller.example" }), await fill(0, T1), await moving(0, 5.5), await letter("发货", 2))],
    ["轨迹是一个多月以前的：单号会重复用，不是这一趟", async () => (await add([CUP, LAMP]), await letter("发货", 6), await fill(0, T1), await moving(0, 40), await letter("发货", 2))],
    ["派送信、签收信", async () => (await first(), await letter("派送", 2), await letter("签收", 1))],
    ["粘贴进来的：时间是粘贴那天", async () => (await first(), await letter("发货", 2, { source: "manual" }))],
    ["一个月以前的旧信", async () => (await add([CUP, LAMP]), await letter("发货", 40), await fill(0, T1), await moving(0, 39.5), await letter("发货", 35))],
  ])("%s", async (_n, run) => {
    await run();
    expect(await boxes()).toHaveLength(1);
  });

  it("人确认过全到了、单子取消了：不建", async () => {
    await first();
    await correctPackageStage(db, (await boxes())[0]!.id, { toStage: "delivered", reason: "DEMO", actor: "user" });
    expect(await confirmOrderFulfillment(db, await orderId(), {})).toMatchObject({ ok: true });
    await letter("发货", 2);
    expect(await numbers()).toEqual([T1]);
    await db.update(orders).set({ status: "已取消", fulfillmentConfirmedAt: null });
    await letter("发货", 1.9);
    expect(await numbers()).toEqual([T1]);
  });

  it("同一封信进了两个邮箱：只多一个", async () => {
    await first();
    await letter("发货", 2);
    await letter("发货", 1.999);
    expect(await numbers()).toEqual([T1, "待填"]);
  });

  it("还并着别的单的：恢复时看不出算哪张的，不建", async () => {
    await first();
    // 同一个号记了两张，合成一张
    const [other] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `订单编号 ${NO}`, mergeKey: "DEMO-AGAIN", status: "待发货" }).returning({ id: orders.id });
    await db.insert(orderItems).values({ orderId: other!.id, name: BOX, quantity: 1 });
    expect(await mergeOrders(db, { keepId: await orderId(), dropIds: [other!.id] })).toMatchObject({ ok: true });
    await letter("发货", 2);
    expect(await numbers()).toEqual([T1]);
  });

  it("拆开记的「号-2」：信写的是整单的号，看不出是哪一张的", async () => {
    await first();
    await add([BOX], { package: { carrier: "UPS", trackingNo: T3 } }, `${NO}-2`);
    await letter("发货", 2);
    expect(await numbers()).toEqual([T1]);
  });
});
