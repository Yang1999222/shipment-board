/** 发货信写了包裹里是哪几样：自动分好哪件在哪个包裹（v3.11.0）。单号、商品、信全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, orderItemAllocations, orderItems, orderPackages, orders, packages, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";
import { MAIL_PARCELS, packFromMails } from "../../server/services/orders/mailParcels.ts";
import { addFollowupLeg } from "../../server/services/packageLegs.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
// 每条测试从空的开始；重建一次数据库要一秒多，清空快得多
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, consolidations, cost_entries, stock_units, sales, review_items, deleted_shipments CASCADE"));

const NO = "250-9600001-1000001";
const [CUP, LAMP, BOX] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"] as const;
const [T1, T2, T3] = ["JD9600000001", "JD9600000002", "JD9600000003"] as const;
type Line = [name: string, quantity: number, price?: number | null];
type Kind = "确认" | "发货" | "派送" | "签收" | "取消" | "退货";
type Site = { sender: string; order: string; qty: string; money: (n: number) => string; track: string; subject: Record<"确认" | "发货" | "派送" | "签收", string> };
const SITES: Record<"日" | "日文" | "德" | "英" | "美", Site> = {
  日: { sender: "shipment-tracking@amazon.co.jp", order: "订单编号", qty: "数量", money: (v) => `${v} JPY`, track: "运单号", subject: { 确认: "已订购：“DEMO”", 发货: "已发货：“DEMO”", 派送: "正在派送：“DEMO”", 签收: "已送达：“DEMO”" } },
  日文: { sender: "shipment-tracking@amazon.co.jp", order: "注文番号", qty: "数量", money: (v) => `￥${v}`, track: "追跡番号", subject: { 确认: "注文済み：「DEMO」", 发货: "発送済み：「DEMO」", 派送: "配達中：「DEMO」", 签收: "配達完了：「DEMO」" } },
  德: { sender: "shipment-tracking@amazon.de", order: "Order #", qty: "Quantity", money: (v) => `€${v}.00`, track: "Tracking", subject: { 确认: "Ordered: “DEMO”", 发货: "Dispatched: “DEMO”", 派送: "Out for delivery: “DEMO”", 签收: "Delivered: “DEMO”" } },
  英: { sender: "shipment-tracking@amazon.co.uk", order: "Order #", qty: "Quantity", money: (v) => `£${v}.00`, track: "Tracking", subject: { 确认: "Ordered: ‘DEMO’", 发货: "Dispatched: ‘DEMO’", 派送: "Out for delivery: ‘DEMO’", 签收: "Delivered: ‘DEMO’" } },
  美: { sender: "shipment-tracking@amazon.com", order: "Order #", qty: "Quantity", money: (v) => `$${v}.00`, track: "Tracking", subject: { 确认: "Ordered: “DEMO”", 发货: "Shipped: “DEMO”", 派送: "Out for delivery: “DEMO”", 签收: "Delivered: “DEMO”" } },
};

/** 德文信：看板现在认不出它是订单信（src/domain/classify.ts 没有德文），进来就忽略了。这里当成已经认出来了，只看分包裹对不对。 */
const GERMAN: Site = { sender: "versandbestaetigung@amazon.de", order: "Bestellnummer", qty: "Menge", money: (v) => `${v},00 €`, track: "Tracking", subject: { 确认: "Bestellt: „DEMO“", 发货: "Versandt: „DEMO“", 派送: "In Zustellung: „DEMO“", 签收: "Zugestellt: „DEMO“" } };

async function mail(kind: Kind, lines: Line[], o: { track?: string; no?: string; site?: Site; sender?: string; subject?: string; more?: string } = {}) {
  const s = o.site ?? SITES.日;
  const subject = o.subject ?? (kind === "取消" ? `已取消：“${lines[0]![0]}”` : kind === "退货" ? "您的退货已送达：“DEMO”" : s.subject[kind]);
  const input = {
    source: "qq_mail", externalId: `p${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject, sender: o.sender ?? s.sender,
    rawText: `${s.sender.split("@")[1]}\n${s.order} ${o.no ?? NO}\n${lines.map(([name, q, price = 900]) => `* ${name}\n${s.qty}: ${q}\n${price == null ? "" : `${s.money(price)}\n`}`).join("\n")}\n${o.track ? `${s.track}: ${o.track}\n` : ""}${o.more ?? ""}`,
  };
  const r = await upsertSourceRecord(db, input);
  if (!r.inserted) throw new Error("没存进去");
  if (s === GERMAN) await db.update(sourceRecords).set({ classification: "shipment", rawText: input.rawText }).where(eq(sourceRecords.id, r.record.id));
  await run(r.record.id);
  return r.record.id;
}
async function run(id: string) {
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, id));
  const done = await processSourceRecord(db, id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
}
const ship = (track: string | undefined, ...lines: Line[]) => mail("发货", lines, { track });

/** 每个包裹里有哪几样、各几件 */
async function packed(no = NO) {
  const rows = await db.select({ name: orderItems.name, no: packages.trackingNo, q: orderItemAllocations.quantity }).from(orderItemAllocations)
    .innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).innerJoin(orders, eq(orders.id, orderItems.orderId)).innerJoin(packages, eq(packages.id, orderItemAllocations.packageId)).where(eq(orders.orderNo, no));
  return rows.map((r) => `${r.no} ${r.name} ×${r.q}`).sort();
}
const logs = (action = MAIL_PARCELS) => db.select().from(auditLogs).where(eq(auditLogs.action, action));
const order = async (no = NO) => {
  const all = await db.select().from(orders).where(eq(orders.orderNo, no));
  expect(all).toHaveLength(1);
  return all[0]!;
};
const boxId = async (no: string) => (await db.select().from(packages).where(eq(packages.trackingNo, no)))[0]!.id;
const itemId = async (name: string) => (await db.select().from(orderItems).where(eq(orderItems.name, name)))[0]!.id;
async function units() {
  await ensureStock(db);
  const rows = await db.select({ id: stockUnits.id, seq: stockUnits.seq, name: orderItems.name, no: packages.trackingNo, place: stockUnits.place, sale: stockUnits.saleState, surplus: stockUnits.surplus }).from(stockUnits)
    .innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).leftJoin(packages, eq(packages.id, stockUnits.packageId));
  return rows.sort((a, b) => (a.name === b.name ? a.seq - b.seq : a.name < b.name ? -1 : 1));
}
const spots = async () => (await units()).map((u) => [u.name, u.no, u.place]);
const arrive = async (no: string, stage = "delivered") => {
  await db.update(packages).set({ stage }).where(eq(packages.trackingNo, no));
  const { refreshOrderStatus } = await import("../../server/services/orders.ts");
  await refreshOrderStatus(db, (await order()).id);
};
const manual = async (items: { name: string; quantity: number; unitPrice?: number }[], tracks: string[] = []) => {
  const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items, actor: "user" });
  for (const trackingNo of tracks) await linkPackage(db, made.order!.id, { trackingNo, stage: "in_transit" });
  return made.order!.id;
};
const shuffles = <T,>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => shuffles([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

describe("四站的发货信", () => {
  it.each([...Object.entries(SITES), ["德文", GERMAN] as const])("%s：两个包裹各装一样，每件在自己那个包裹里", async (_, site) => {
    await mail("确认", [[CUP, 1], [LAMP, 1]], { site });
    await mail("发货", [[CUP, 1]], { site, track: T1 });
    // 第一个包裹里只有杯子：台灯还不知道在哪，不算在它里面
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`]);
    expect(await spots()).toEqual([[CUP, T1, "transit"], [LAMP, null, "transit"]]);
    await mail("发货", [[LAMP, 1]], { site, track: T2 });
    const both = [`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`];
    expect(await packed()).toEqual(both);
    await arrive(T1);
    expect(await spots()).toEqual([[CUP, T1, "inhand"], [LAMP, T2, "transit"]]);
    // 派送、签收信再来，一样的结果，也不多写
    await mail("派送", [[LAMP, 1]], { site, track: T2 });
    await mail("签收", [[CUP, 1]], { site, track: T1 });
    expect(await packed()).toEqual(both);
    expect(await logs()).toHaveLength(2);
  });

  it("信先来后到都一样，每封再读一遍也一样", async () => {
    const letters: [Kind, Line[], number][] = [["确认", [[CUP, 3], [LAMP, 1], [BOX, 1]], 0], ["发货", [[CUP, 2]], 1], ["发货", [[CUP, 1], [LAMP, 1]], 2], ["签收", [[CUP, 2]], 1]];
    for (const [i, list] of shuffles(letters).entries()) {
      const k = String(i).padStart(3, "0");
      const [no, tracks] = [`250-96${k}02-1000002`, ["", `JD97${k}00001`, `JD97${k}00002`]];
      const sent: string[] = [];
      for (const [kind, lines, box] of list) sent.push(await mail(kind, lines, { no, track: tracks[box] || undefined }));
      const want = [`${tracks[1]} ${CUP} ×2`, `${tracks[2]} ${CUP} ×1`, `${tracks[2]} ${LAMP} ×1`].sort();
      const about = list.map((l) => l[0] + l[2]).join(" → ");
      expect(await packed(no), about).toEqual(want);
      const before = (await logs()).length;
      for (const id of [...sent].reverse()) await run(id);
      expect(await packed(no), `${about}，再读一遍`).toEqual(want);
      expect((await logs()).length).toBe(before);
    }
  });
});

describe("只在说得清时分", () => {
  it("只有一个包裹：不写，库存照旧都算在它里面", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1], [LAMP, 1]);
    expect(await packed()).toEqual([]);
    expect(await spots()).toEqual([[CUP, T1, "transit"], [LAMP, T1, "transit"]]);
  });

  it("没有确认信、同一样分两箱：件数加成 2，一箱一件", async () => {
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${CUP} ×1`]);
    expect((await spots()).sort()).toEqual([[CUP, T1, "transit"], [CUP, T2, "transit"]]);
  });

  it("名字对不上的不分，别的照分", async () => {
    await manual([{ name: CUP, quantity: 1 }, { name: "DEMO 我起的名字", quantity: 1 }]);
    await ship(T1, [CUP, 1, null]);
    await ship(T2, [LAMP, 1, null]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`]);
    // 只分清了一部分：两个包裹都到了，还是「已签收」，不能一直停在「部分签收」
    await arrive(T1);
    expect((await order()).status).toBe("部分签收");
    await arrive(T2);
    expect((await order()).status).toBe("已签收");
  });

  it("加起来比买的还多的那样不分", async () => {
    await manual([{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1], [LAMP, 1]);
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`]);
  });

  it("后来的信说得对不上了：照信分过的退掉", async () => {
    await manual([{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 2 }]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`]);
    await ship(T3, [CUP, 1]);
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`]);
  });

  it("商品都分完了、还有一个写着单号的包裹是空的：前后矛盾，都不分", async () => {
    await manual([{ name: CUP, quantity: 1 }], [T2]);
    await ship(T1, [CUP, 1]);
    expect(await packed()).toEqual([]);
  });

  it("第一个包裹的信没列商品：剩下只有一件，就在它那里；剩两件以上不猜", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1);
    await ship(T2, [LAMP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`]);
    expect((await logs())[0]!.summary).toContain("剩下的只可能在这里");

    const no = "250-9600009-1000009";
    await mail("确认", [[CUP, 2], [LAMP, 1]], { no });
    await mail("发货", [], { no, track: "JD9600000091" });
    await mail("发货", [[LAMP, 1]], { no, track: "JD9600000092" });
    expect(await packed(no)).toEqual([`JD9600000092 ${LAMP} ×1`]);
  });

  it("猜的那件，后来的信说在别的包裹里：照信的", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 2]]);
    await ship(T1);
    await ship(T2, [LAMP, 2]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×2`]);
    await ship(T3, [CUP, 1]);
    // T1 又成了空的：说不清了
    expect(await packed()).toEqual([]);
    // T1 说里面有一件台灯，台灯就多出来了：台灯不分，杯子说得清
    await mail("派送", [[LAMP, 1]], { track: T1 });
    expect(await packed()).toEqual([`${T3} ${CUP} ×1`]);
  });

  it("同名不同价的两行：信里写了价就分得清，没写就不分", async () => {
    await manual([{ name: CUP, quantity: 1, unitPrice: 900 }, { name: CUP, quantity: 1, unitPrice: 700 }]);
    await ship(T1, [CUP, 1, 700]);
    await ship(T2, [CUP, 1, 900]);
    const at = await db.select({ price: orderItems.unitPrice, no: packages.trackingNo }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).innerJoin(packages, eq(packages.id, orderItemAllocations.packageId));
    expect(at.map((r) => `${Number(r.price)} ${r.no}`).sort()).toEqual([`700 ${T1}`, `900 ${T2}`]);
    await db.delete(orders);
    await db.delete(sourceRecords);
    await db.delete(packages);
    await manual([{ name: CUP, quantity: 1, unitPrice: 900 }, { name: CUP, quantity: 1, unitPrice: 700 }]);
    await ship(T1, [CUP, 1, null]);
    await ship(T2, [CUP, 1, null]);
    expect(await packed()).toEqual([]);
  });

  it("分开买的同名两行（价一样）：一行一个包裹，件数不变", async () => {
    await manual([{ name: CUP, quantity: 1, unitPrice: 900 }, { name: CUP, quantity: 1, unitPrice: 900 }]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${CUP} ×1`]);
    expect((await units()).map((u) => u.no).sort()).toEqual([T1, T2]);
  });

  it("以前重复读出来的同名几行：只算一份，分在一行上", async () => {
    const id = await manual([{ name: CUP, quantity: 1 }, { name: CUP, quantity: 1, unitPrice: 900 }, { name: LAMP, quantity: 1 }]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`]);
    expect(await spots()).toEqual([[CUP, T1, "transit"], [LAMP, T2, "transit"]]);
    expect(id).toBeTruthy();
  });

  it("一封信里写着两个包裹的单号：不知道哪样在哪个里面，不看它", async () => {
    await mail("确认", [[CUP, 2], [LAMP, 2]]);
    await ship(T2, [LAMP, 1]);
    await mail("发货", [[CUP, 2], [LAMP, 1]], { track: T1, more: `运单号: ${T2}\n` });
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`]);
  });
});

describe("不该动的不动", () => {
  it("人在「商品分配」里分过的，信不再动；全清空了也算分过", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    const id = (await order()).id;
    const saved = [{ orderItemId: await itemId(CUP), packageId: await boxId(T2), quantity: 1 }];
    await replaceOrderAllocations(db, id, { allocations: saved, actor: "user" });
    await mail("签收", [[CUP, 1]], { track: T1 });
    expect(await packed()).toEqual([`${T2} ${CUP} ×1`]);
    await replaceOrderAllocations(db, id, { allocations: [], actor: "user" });
    await mail("签收", [[LAMP, 1]], { track: T2 });
    expect(await packed()).toEqual([]);
  });

  it("运单详情里分过包裹的（order.parcels）、分配不是照信写的，都不动", async () => {
    const id = await manual([{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }], [T1]);
    await db.insert(auditLogs).values({ actor: "user", action: "order.parcels", objectType: "order", objectId: id, summary: "DEMO", diff: { assigned: true } });
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    expect(await packed()).toEqual([]);
    await db.delete(auditLogs).where(eq(auditLogs.action, "order.parcels"));
    // 不知道是谁写的分配：当成人分的
    await db.insert(orderItemAllocations).values({ orderItemId: await itemId(CUP), packageId: await boxId(T2), quantity: 1 });
    await packFromMails(db, id);
    expect(await packed()).toEqual([`${T2} ${CUP} ×1`]);
  });

  it("取消信、退货信、转运商的信、合箱以后那一段的单号：都不拿来分", async () => {
    await mail("确认", [[CUP, 2], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    const want = [`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`];
    expect(await packed()).toEqual(want);
    await mail("退货", [[CUP, 2]], { track: T2 });
    await mail("发货", [[CUP, 2]], { track: T2, sender: "notice@buyandship.example", subject: "Buyandship：已发货" });
    expect(await packed()).toEqual(want);
    // 两个包裹合成一箱，走同一个国内单号
    for (const no of [T1, T2]) expect(await addFollowupLeg(db, await boxId(no), { trackingNo: "SF9600000000009", carrier: "顺丰" })).toMatchObject({ ok: true });
    await mail("签收", [[CUP, 2], [LAMP, 1]], { track: "SF9600000000009" });
    const at = await db.select({ name: orderItems.name, q: orderItemAllocations.quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId));
    expect(at.map((r) => `${r.name} ×${r.q}`).sort()).toEqual([`${LAMP} ×1`, `${CUP} ×1`].sort());
  });

  it("换了后续单号，商家又来写旧单号的信：不多建；以前多挂了一个一样的，商品还在原来那个里", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    const first = await boxId(T1);
    await addFollowupLeg(db, first, { trackingNo: "SF9600000000009", carrier: "顺丰" });
    const want = [`${T2} ${LAMP} ×1`, `SF9600000000009 ${CUP} ×1`].sort();
    await mail("派送", [[CUP, 1]], { track: T1 });
    expect(await packed()).toEqual(want);
    expect(await db.select().from(packages)).toHaveLength(2);
    // 以前的版本会多挂一个
    await linkPackage(db, (await order()).id, { trackingNo: T1, stage: "in_transit", linkSource: "auto" });
    await mail("签收", [[CUP, 1]], { track: T1 });
    expect(await db.select().from(packages)).toHaveLength(3);
    expect(await packed()).toEqual(want);
  });

  it("只买了一件、走转运的也一样：以前多挂的那个不算，库存认原来那个包裹", async () => {
    await ship(T1, [CUP, 1]);
    await addFollowupLeg(db, await boxId(T1), { trackingNo: "SF9600000000009", carrier: "顺丰" });
    await linkPackage(db, (await order()).id, { trackingNo: T1, stage: "in_transit", linkSource: "auto" });
    await mail("签收", [[CUP, 1]], { track: T1 });
    expect(await spots()).toEqual([[CUP, "SF9600000000009", "transit"]]);
    await arrive("SF9600000000009");
    expect((await order()).status).toBe("已签收");
    expect(await spots()).toEqual([[CUP, "SF9600000000009", "inhand"]]);
  });

  it("取消了一样：那一样的分配留着，别的照旧", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1], [BOX, 1]]);
    await mail("取消", [[BOX, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`]);
  });

  it("人改过商品名：信里的名字对不上了，照信分好的还留着", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    const id = (await order()).id;
    const first = (await db.select().from(orderItems).where(eq(orderItems.orderId, id)))[0]!;
    const r = await call(db, "PATCH", `/api/orders/${id}`, { itemName: "DEMO 我起的名字" });
    expect(r.status, r.text).toBe(200);
    await mail("签收", [[CUP, 1]], { track: T1 });
    await mail("签收", [[LAMP, 1]], { track: T2 });
    const now = (await packed()).map((x) => x.replace("DEMO 我起的名字", first.name));
    expect(now).toEqual([`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`]);
  });

  it("写了分配，订单版本加一：正开着在改的，存的时候先看到新的", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    const before = (await order()).rowVersion;
    await ship(T2, [LAMP, 1]);
    const after = (await order()).rowVersion;
    expect(after).toBe(before + 1);
    await mail("签收", [[LAMP, 1]], { track: T2 });
    expect((await order()).rowVersion).toBe(after);
  });
});

describe("库存", () => {
  /** v3.12.0 以前：只有一个包裹时，信里写的只是一部分也不记，库存当两件都在里面 */
  const asBefore = async () => {
    await db.delete(orderItemAllocations);
    await db.delete(auditLogs).where(eq(auditLogs.action, MAIL_PARCELS));
    await db.update(stockUnits).set({ packageId: await boxId(T1) });
  };

  it.each([["上架了", "listed"], ["卖出了", "sold"]])("%s的那件留在原来的包裹，换过去的是没动过的", async (_, state) => {
    await mail("确认", [[CUP, 2]]);
    await ship(T1, [CUP, 1]);
    await asBefore();
    const all = await units();
    expect(all.map((u) => u.no)).toEqual([T1, T1]);
    const moved = all[1]!;
    await db.update(stockUnits).set({ saleState: state }).where(eq(stockUnits.id, moved.id));
    await ship(T2, [CUP, 1]);
    const now = await units();
    expect(now.map((u) => u.id)).toEqual(all.map((u) => u.id));
    expect(now.find((u) => u.id === moved.id)).toMatchObject({ no: T1, sale: state, surplus: false });
    expect(now.find((u) => u.id !== moved.id)!.no).toBe(T2);
  });

  it("单独记过费用的那件也留在原来的包裹，费用还在它身上", async () => {
    await mail("确认", [[CUP, 2]]);
    await ship(T1, [CUP, 1]);
    await asBefore();
    const all = await units();
    const paid = all[1]!;
    await db.insert(costEntries).values({ scopeType: "unit", scopeId: paid.id, kind: "other", amount: "10", currency: "CNY", paidAt: new Date("2026-12-05T00:00:00Z") } as typeof costEntries.$inferInsert);
    await ship(T2, [CUP, 1]);
    expect((await units()).find((u) => u.id === paid.id)!.no).toBe(T1);
    expect(await db.select().from(costEntries).where(and(eq(costEntries.scopeType, "unit"), eq(costEntries.scopeId, paid.id)))).toHaveLength(1);
  });

  it("分开买的两行：卖出的那行留在原来的包裹", async () => {
    for (const pick of [0, 1]) {
      await db.delete(orders);
      await db.delete(sourceRecords);
      await db.delete(packages);
      await manual([{ name: CUP, quantity: 1, unitPrice: 900 }, { name: CUP, quantity: 1, unitPrice: 900 }]);
      await ship(T2, [CUP, 1]);
      const sold = (await units())[pick]!;
      await db.update(stockUnits).set({ saleState: "sold" }).where(eq(stockUnits.id, sold.id));
      await ship(T1, [CUP, 1]);
      expect((await units()).find((u) => u.id === sold.id)).toMatchObject({ no: T2, sale: "sold", surplus: false });
    }
  });

  it("两个包裹各到各的：订单状态、每件的位置都跟着", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    await ship(T2, [LAMP, 1]);
    await arrive(T2);
    expect((await order()).status).toBe("部分签收");
    expect(await spots()).toEqual([[CUP, T1, "transit"], [LAMP, T2, "inhand"]]);
    await arrive(T1, "at_warehouse");
    expect(await spots()).toEqual([[CUP, T1, "warehouse"], [LAMP, T2, "inhand"]]);
    await arrive(T1);
    expect((await order()).status).toBe("已签收");
  });
});

describe("老路径", () => {
  it("删掉一个包裹再恢复：分配跟着回来，信再读一遍也不变", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    const last = await ship(T2, [LAMP, 1]);
    const want = await packed();
    const gone = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: (await order()).id, packageId: await boxId(T1) }] });
    expect(gone.status, gone.text).toBe(200);
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`]);
    // 只剩一个包裹时来的信不动分配
    await run(last);
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`]);
    const { items } = (await call(db, "GET", "/api/trash")).json as { items: { id: string }[] };
    const back = await call(db, "POST", "/api/trash/restore", { ids: items.map((x) => x.id) });
    expect(back.json, back.text).toMatchObject({ ok: true, failed: [] });
    expect(await packed()).toEqual(want);
    await run(last);
    expect(await packed()).toEqual(want);
  });

  it("并着别的单的不动", async () => {
    await mail("确认", [[CUP, 1], [LAMP, 1]]);
    await ship(T1, [CUP, 1]);
    const id = (await order()).id;
    await db.insert(auditLogs).values({ actor: "user", action: "order.merge", objectType: "order", objectId: id, summary: "DEMO", diff: { dropIds: ["00000000-0000-4000-8000-000000000001"], trashIds: ["00000000-0000-4000-8000-000000000002"], itemsFrom: id, amount: null } });
    await ship(T2, [LAMP, 1]);
    expect(await packed()).toEqual([`${T1} ${CUP} ×1`]);
    expect(await db.select().from(orderPackages)).toHaveLength(2);
  });
});
