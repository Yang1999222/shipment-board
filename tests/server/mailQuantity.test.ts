/** 同一件货分几个包裹发、没有确认信时，件数加起来；人填过的金额，来信不改。单号、金额、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { MailFix, StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder } from "../../server/services/orders.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const NO = "250-9500001-1000001";
const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
const [T1, T2, T3] = ["JD9500000001", "JD9500000002", "JD9500000003"] as const;
type Line = [name: string, quantity: number];
const SUBJECT = { 确认: "已订购：“DEMO”", 发货: "已发货：“DEMO”", 派送: "正在派送：“DEMO”", 签收: "已送达：“DEMO”", 退货: "您的退货已送达：“DEMO”", 退款: "Your refund for ‘DEMO’" };

async function mail(kind: keyof typeof SUBJECT, lines: Line[], o: { track?: string; total?: string; no?: string } = {}) {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: SUBJECT[kind], sender: "shipment-tracking@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${o.no ?? NO}\n${lines.map(([name, q]) => `* ${name}\n数量: ${q}\n900 JPY\n`).join("\n")}\n${o.track ? `运单号: ${o.track}\n` : ""}${o.total ? `总价 ${o.total}\n` : ""}`,
  });
  if (!r.inserted) throw new Error("没存进去");
  await run(r.record.id);
  return r.record.id;
}
async function run(id: string) {
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, id));
  const done = await processSourceRecord(db, id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
}
const ship = (track: string | undefined, ...lines: Line[]) => mail("发货", lines, { track });
const pieces = async () => Object.fromEntries((await db.select().from(orderItems)).map((i) => [i.name, i.quantity]));
const only = async () => {
  const all = await db.select().from(orders);
  expect(all).toHaveLength(1);
  return all[0]!;
};
const units = async () => ((await call(db, "GET", "/api/stock?size=100")).json as StockPage).units;
const changes = async () => (await db.select().from(auditLogs).where(eq(auditLogs.action, "order.mail_quantity"))).map((l) => l.diff);
const listed = async () => ((await call(db, "GET", "/api/stock/mail-check")).json as { fixes: MailFix[] }).fixes.flatMap((f) => f.lines.map((l) => [l.name, l.from, l.to]));

describe("件数：没有确认信", () => {
  it("分两个包裹各发一件：记 2 件，库存也是 2 件，写操作记录", async () => {
    await ship(T1, [CUP, 1]);
    const [first] = await units();
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 2 });
    const now = await units();
    expect(now).toHaveLength(2);
    // 原来那件还是那件，不是删了重建
    expect(now.map((u) => u.id)).toContain(first!.id);
    expect(await changes()).toMatchObject([{ lines: [{ name: CUP, from: 1, to: 2 }] }]);
  });

  it("同一个包裹的发货、派送、签收各来一封：还是 1 件；单号写法不一样也认得", async () => {
    await ship(T1, [CUP, 1]);
    await mail("派送", [[CUP, 1]], { track: T1.toLowerCase() });
    await mail("签收", [[CUP, 1]], { track: T1 });
    expect(await pieces()).toEqual({ [CUP]: 1 });
    expect(await changes()).toEqual([]);
  });

  it("没写单号的信不加也不减", async () => {
    await ship(T1, [CUP, 1]);
    await ship(undefined, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
    await ship(T2, [CUP, 2]);
    await ship(undefined, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 3 });
  });

  it("退货、退款的信也列商品、也带单号：不当成又发了一箱", async () => {
    await ship(T1, [CUP, 1]);
    await mail("退货", [[CUP, 1]], { track: T2 });
    await mail("退款", [[CUP, 1]], { track: T3 });
    expect(await pieces()).toEqual({ [CUP]: 1 });
    // 退货信写的件数更多，或者没写单号，也不加
    await mail("退货", [[CUP, 3]], { track: T2 });
    await mail("退款", [[CUP, 3]]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
  });

  it("商品名里带 Return、Exchange 的，照样加", async () => {
    const named = "DEMO Return Exchange 游戏卡";
    for (const track of [T1, T2]) {
      const r = await upsertSourceRecord(db, {
        source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: `已发货：“${named}”`, sender: "shipment-tracking@amazon.co.jp",
        rawText: `Amazon.co.jp\n订单编号 ${NO}\n* ${named}\n数量: 1\n900 JPY\n\n运单号: ${track}\n`,
      });
      await run((r as { record: { id: string } }).record.id);
    }
    expect(await pieces()).toEqual({ [named]: 2 });
  });

  it("同一封信重新处理几遍，不会重复加", async () => {
    const a = await ship(T1, [CUP, 1]);
    const b = await ship(T2, [CUP, 1]);
    for (const id of [b, a, b, a]) await run(id);
    expect(await pieces()).toEqual({ [CUP]: 2 });
    expect(await changes()).toHaveLength(1);
  });

  it("一单几样：各加各的；后来才出现的商品也对", async () => {
    await ship(T1, [CUP, 1], [LAMP, 1]);
    await ship(T2, [CUP, 2]);
    expect(await pieces()).toEqual({ [CUP]: 3, [LAMP]: 1 });
    await ship(T3, [LAMP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 3, [LAMP]: 2 });
  });
});

describe("件数：有确认信", () => {
  it("确认信写 2 件，再分两个包裹发：还是 2 件", async () => {
    await mail("确认", [[CUP, 2]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 2 });
    expect(await changes()).toEqual([]);
  });

  it("确认信写 1 件，换了快递单号又来一封发货：不加", async () => {
    await mail("确认", [[CUP, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
  });

  it("确认信后到：少了的补上，多了的退回确认信写的", async () => {
    await ship(T1, [CUP, 1]);
    await mail("确认", [[CUP, 3]]);
    expect(await pieces()).toEqual({ [CUP]: 3 });
    await db.delete(orders);
    await db.delete(sourceRecords);
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 2 });
    await mail("确认", [[CUP, 1]]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
  });

  it("早先就记多了的，不自动减，列在「按邮件核对」里等人点", async () => {
    await mail("确认", [[CUP, 1]]);
    await db.update(orderItems).set({ quantity: 7 });
    await ship(T1, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 7 });
    expect(await listed()).toEqual([[CUP, 7, 1]]);
  });

  it("旧版本就少记了的，新信来了也不自动加，一样等人点", async () => {
    await mail("确认", [[CUP, 3]]);
    await db.update(orderItems).set({ quantity: 1 });
    await ship(T1, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
    expect(await listed()).toEqual([[CUP, 1, 3]]);
  });
});

describe("件数：不该动的", () => {
  it("手动录入的单，以人填的为准", async () => {
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 1 }], actor: "user" });
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
  });

  it.each(["锁着", "又解锁了"])("人改过商品的：%s，不动", async (how) => {
    await ship(T1, [CUP, 1]);
    const { id } = await only();
    expect((await call(db, "PATCH", `/api/orders/${id}`, { itemName: "DEMO 我改的名字" })).status).toBe(200);
    if (how !== "锁着") expect((await call(db, "PATCH", `/api/orders/${id}`, { unlock: ["itemName"] })).status).toBe(200);
    await ship(T2, [CUP, 1]);
    expect(Object.values(await pieces())).toEqual([1]);
  });

  it("点过「不用改」的，不动", async () => {
    await ship(T1, [CUP, 1]);
    await db.insert(auditLogs).values({ actor: "user", action: "order.mail_keep", objectType: "order", objectId: (await only()).id, summary: "核对过邮件，不用改", diff: {} });
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
  });

  it("单里有两样名字很像的：名字一字不差的才加，分不清是哪样就不猜", async () => {
    await ship(T1, [CUP, 1], [`${CUP} 蓝色`, 1]);
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 2, [`${CUP} 蓝色`]: 1 });
    await db.delete(auditLogs).where(eq(auditLogs.action, "order.mail_quantity"));
    await db.update(orderItems).set({ name: `${CUP} 红色`, quantity: 1 }).where(eq(orderItems.name, CUP));
    await ship(T3, [CUP, 1]);
    expect(await pieces()).toEqual({ [`${CUP} 红色`]: 1, [`${CUP} 蓝色`]: 1 });
  });

  it.each([["都没写价", [null, null]], ["一行写了价", ["900", null]], ["都写了价", ["900", "900"]]] as const)("同名两行、各自分到不同包裹（%s）：信里合起来写 2 件，不多加；信里加到 3 件才加 1 件；改名两行一起改", async (_, prices) => {
    await ship(T1, [CUP, 1]);
    const o = await only();
    const [a] = await db.select().from(orderItems);
    await db.update(orderItems).set({ unitPrice: prices[0] }).where(eq(orderItems.id, a!.id));
    const [b] = await db.insert(orderItems).values({ orderId: o.id, name: CUP, quantity: 1, unitPrice: prices[1] }).returning();
    const [p1] = await db.select().from(packages);
    const [p2] = await db.insert(packages).values({ carrier: "京东", trackingNo: T2, stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o.id, packageId: p2!.id });
    await db.insert(orderItemAllocations).values([{ orderItemId: a!.id, packageId: p1!.id, quantity: 1 }, { orderItemId: b!.id, packageId: p2!.id, quantity: 1 }]);
    const all = async () => (await db.select().from(orderItems)).map((i) => i.quantity).sort();
    await ship(T2, [CUP, 1]);
    expect(await all()).toEqual([1, 1]);
    await mail("确认", [[CUP, 2]]);
    expect(await all()).toEqual([1, 1]);
    expect(await listed()).toEqual([]);
    await mail("确认", [[`${CUP} 带盖`, 3]]);
    expect(await all()).toEqual([1, 2]);
    expect(new Set((await db.select().from(orderItems)).map((i) => i.name))).toEqual(new Set([`${CUP} 带盖`]));
    expect(await listed()).toEqual([]);
    expect(await units()).toHaveLength(3);
  });

  it("同名两行、各自分到不同包裹，整单就这一样：确认信换了叫法、写了单价，也不多加一行", async () => {
    await ship(T1, [CUP, 1]);
    const o = await only();
    const [a] = await db.select().from(orderItems);
    const [b] = await db.insert(orderItems).values({ orderId: o.id, name: CUP, quantity: 1 }).returning();
    const [p1] = await db.select().from(packages);
    const [p2] = await db.insert(packages).values({ carrier: "京东", trackingNo: T2, stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o.id, packageId: p2!.id });
    await db.insert(orderItemAllocations).values([{ orderItemId: a!.id, packageId: p1!.id, quantity: 1 }, { orderItemId: b!.id, packageId: p2!.id, quantity: 1 }]);
    await mail("确认", [["样品 不锈钢随行杯", 2]]);
    expect((await db.select().from(orderItems)).map((i) => [i.quantity, Number(i.unitPrice)])).toEqual([[1, 900], [1, 900]]);
    expect(await units()).toHaveLength(2);
  });

  it("合并过的单，件数是合并时人定的：不动", async () => {
    await ship(T1, [CUP, 1]);
    const { id } = await only();
    const [twin] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `订单编号 ${NO}`, status: "运输中" }).returning();
    await db.insert(orderItems).values({ orderId: twin!.id, name: CUP, quantity: 1 });
    expect((await call(db, "POST", "/api/orders/merge", { keepId: id, dropIds: [twin!.id] })).json).toMatchObject({ ok: true });
    await ship(T2, [CUP, 1]);
    expect(await pieces()).toEqual({ [CUP]: 1 });
  });
});

describe("人填过的金额，来信不改", () => {
  const paid = async () => { const o = await only(); return `${o.amount == null ? null : Number(o.amount)} ${o.currency}`; };
  const confirm = (total = "990 JPY") => mail("确认", [[CUP, 1]], { total });
  const skipped = async () => (await db.select().from(auditLogs).where(eq(auditLogs.action, "order.mail_update"))).flatMap((l) => (l.diff as { conflicts: { field: string }[] }).conflicts.map((c) => c.field));

  it("在「补价格」里填的：确认信写的不一样也不改，只记在操作记录里", async () => {
    const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 1 }], actor: "mail_job" });
    expect((await call(db, "POST", "/api/stock/order-cost", { items: [{ orderId: made.order!.id, amount: "5000", currency: "JPY" }] })).json).toMatchObject({ ok: true, changed: 1 });
    await confirm();
    expect(await paid()).toBe("5000 JPY");
    expect(await skipped()).toEqual(["amount"]);
  });

  it("信里的数一样：不算不一样，不多记", async () => {
    const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 1 }], actor: "mail_job" });
    await call(db, "POST", "/api/stock/order-cost", { items: [{ orderId: made.order!.id, amount: "990", currency: "JPY" }] });
    await confirm();
    expect([await paid(), await skipped()]).toEqual(["990 JPY", []]);
  });

  it("在详情里改过、又解锁了的，也不改；币种一起管住", async () => {
    await confirm("1200 JPY");
    const { id } = await only();
    expect((await call(db, "PATCH", `/api/orders/${id}`, { amount: "45", currency: "USD" })).status).toBe(200);
    expect((await call(db, "PATCH", `/api/orders/${id}`, { unlock: ["amount", "currency"] })).status).toBe(200);
    await confirm();
    await ship(T1, [CUP, 1]);
    expect(await paid()).toBe("45 USD");
  });

  it("建单时就填了的，也不改", async () => {
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, amount: "5000", currency: "JPY", items: [{ name: CUP, quantity: 1 }], actor: "user" });
    await confirm();
    expect([await paid(), await skipped()]).toEqual(["5000 JPY", ["amount"]]);
  });

  it("合并时从另一张带过来的、那张是人填的，也不改", async () => {
    const [bare] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NO, status: "运输中" }).returning();
    const [twin] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `订单编号 ${NO}`, status: "运输中" }).returning();
    await db.insert(orderItems).values([bare!, twin!].map((o) => ({ orderId: o.id, name: CUP, quantity: 1 })));
    await call(db, "POST", "/api/stock/order-cost", { items: [{ orderId: twin!.id, amount: "5000", currency: "JPY" }] });
    expect((await call(db, "POST", "/api/orders/merge", { keepId: bare!.id, dropIds: [twin!.id] })).json).toMatchObject({ ok: true });
    expect(await paid()).toBe("5000 JPY");
    await confirm();
    expect(await paid()).toBe("5000 JPY");
  });

  it("人把金额清空、又解锁了的：信可以补上", async () => {
    await confirm("1200 JPY");
    const { id } = await only();
    await call(db, "PATCH", `/api/orders/${id}`, { amount: null, unlock: ["amount"] });
    expect((await call(db, "PATCH", `/api/orders/${id}`, { unlock: ["amount"] })).status).toBe(200);
    expect(await paid()).toBe("null JPY");
    await confirm();
    expect(await paid()).toBe("990 JPY");
  });

  it("没人动过的照旧：确认信能改", async () => {
    await confirm("1200 JPY");
    await confirm();
    expect(await paid()).toBe("990 JPY");
  });
});
