/**
 * 亚马逊的发货信里没有快递单号，只有它自己的包裹编号（v3.13.0）：照它认出一单分几个包裹、先建好等人填单号。
 * 单号、编号、商品、信全是编的。信的日子照今天往前算：旧信不建包裹。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq, sql } from "drizzle-orm";
import type { BoardToday } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, orderItemAllocations, orderItems, orderPackages, orders, packages, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { mailAmounts } from "../../server/services/mailIngest/amounts.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { confirmOrderFulfillment, correctPackageStage, createOrder, unlinkPackageFromOrder } from "../../server/services/orders.ts";
import { MAIL_PARCELS, mailedBoxes, packFromMails } from "../../server/services/orders/mailParcels.ts";
import { readParcels, saveParcels } from "../../server/services/orders/parcels.ts";
import { setPackageTracking } from "../../server/services/packageLegs.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { todayForRole } from "../../server/services/stock/redact.ts";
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
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, events, consolidations, cost_entries, stock_units, sales, review_items, deleted_shipments CASCADE"));

const NO = "250-9600001-1000001";
const [CUP, LAMP, BOX] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"] as const;
const [T1, T2] = ["JD9600000001", "JD9600000002"] as const;
const DAY = 24 * 3_600_000;
type Line = [name: string, quantity: number, price?: number | null];
const SUBJECT = { 确认: "已订购：“DEMO”", 发货: "已发货：“DEMO”", 派送: "配送途中：“DEMO”", 签收: "已送达：“DEMO”" } as const;
const linkOf = (id: string, no: string) => `https://www.amazon.co.jp/progress-tracker/package?_encoding=UTF8&orderId=${no}&packageIndex=0&shipmentId=${id}&vt=NOTIFICATIONS`;

/** `box`：亚马逊给这个包裹的编号；`ago`：几天前来的 */
async function mail(kind: keyof typeof SUBJECT, box: string, lines: Line[], o: { ago?: number; no?: string; subject?: string; more?: string; source?: string } = {}) {
  const no = o.no ?? NO;
  const r = await upsertSourceRecord(db, {
    source: o.source ?? "qq_mail", externalId: `s${++n}`, receivedAt: new Date(Date.now() - (o.ago ?? 1) * DAY + n * 1000), subject: o.subject ?? SUBJECT[kind], sender: "shipment-tracking@amazon.co.jp",
    rawText: `amazon.co.jp\n订单编号 ${no}\n${lines.map(([name, q, price = 900]) => `* ${name}\n数量: ${q}\n${price == null ? "" : `${price} JPY\n`}`).join("\n")}\n${box ? `追踪包裹\n[${linkOf(box, no)}]\n` : ""}${o.more ?? ""}`,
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
const order = async (no = NO) => {
  const all = await db.select().from(orders).where(eq(orders.orderNo, no));
  expect(all).toHaveLength(1);
  return all[0]!;
};
const boxes = async (no = NO) => (await db.select({ p: packages }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).innerJoin(orders, eq(orders.id, orderPackages.orderId)).where(eq(orders.orderNo, no)).orderBy(asc(orderPackages.createdAt), asc(packages.id))).map((r) => r.p);
/** 每个包裹：单号、走到哪、里面分了哪几样 */
async function seen(no = NO) {
  const out: string[] = [];
  for (const p of await boxes(no)) {
    const items = await db.select({ name: orderItems.name, q: orderItemAllocations.quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).where(eq(orderItemAllocations.packageId, p.id));
    out.push([p.trackingNo ?? "待填", p.stage, ...items.map((i) => `${i.name} ×${i.q}`).sort()].join("｜"));
  }
  return out;
}
const spots = async () => {
  await ensureStock(db);
  const list = await boxes();
  const rows = await db.select({ name: orderItems.name, box: stockUnits.packageId, place: stockUnits.place }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId));
  return rows.map((r) => `${r.name} ${r.box ? `包裹${list.findIndex((p) => p.id === r.box) + 1}` : "没选包裹"} ${r.place}`).sort();
};
const logs = () => db.select().from(auditLogs).where(eq(auditLogs.action, MAIL_PARCELS)).orderBy(asc(auditLogs.createdAt));
const byHand = async (items: Line[], trackingNo?: string, o: { status?: string } = {}) =>
  (await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: items.map(([name, quantity]) => ({ name, quantity })), actor: "user", ...(trackingNo ? { package: { trackingNo } } : {}), ...o })).order!.id;
const arrive = async (at: number) => {
  await correctPackageStage(db, (await boxes())[at]!.id, { toStage: "delivered", reason: "DEMO", actor: "user" });
  return (await order()).status;
};
const BOTH = [`待填｜in_transit｜${CUP} ×1`, `待填｜in_transit｜${LAMP} ×1`];

describe("看板里还没有包裹", () => {
  it("一单分两个包裹发：各建一个等填单号，里面是哪样写清楚；单号填进去还是这两个，信再来、再读都不多建", async () => {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    expect((await order()).status).toBe("待发货");
    const first = await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    expect(await seen()).toEqual([BOTH[0]]);
    expect(await order()).toMatchObject({ status: "运输中" });
    // 台灯还没发
    expect(await spots()).toEqual([`${CUP} 包裹1 transit`, `${LAMP} 没选包裹 transit`].sort());
    const second = await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3 });
    expect(await seen()).toEqual(BOTH);
    expect(await spots()).toEqual([`${CUP} 包裹1 transit`, `${LAMP} 包裹2 transit`].sort());
    expect((await logs()).map((l) => l.summary)).toEqual([
      `信里说发货了，先建好 1 个包裹，等你填单号。按发货信分好包裹：「${CUP}」1 件在 待填单号的包裹`,
      `信里说发货了，先建好 1 个包裹，等你填单号。按发货信分好包裹：「${CUP}」1 件在 待填单号的包裹，「${LAMP}」1 件在 待填单号的包裹`,
    ]);

    const [a, b] = await boxes();
    expect(await setPackageTracking(db, b!.id, { trackingNo: T2, actor: "user" })).toMatchObject({ ok: true });
    expect(await setPackageTracking(db, a!.id, { trackingNo: T1, actor: "user" })).toMatchObject({ ok: true });
    await mail("派送", "DEMOb2", [[LAMP, 1]], { ago: 1 });
    await mail("派送", "DEMOa1", [[CUP, 1]], { ago: 1 });
    for (const id of [second, first]) await run(id);
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`, `${T2}｜in_transit｜${LAMP} ×1`]);
    expect(await logs()).toHaveLength(2);
    expect(await arrive(0)).toBe("部分签收");
    expect(await arrive(1)).toBe("已签收");
  });

  it("整单一个包裹：建一个，不写分配，库存都在它里面；到了就是已签收", async () => {
    await mail("确认", "", [[CUP, 2], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 2], [LAMP, 1]]);
    expect(await seen()).toEqual(["待填｜in_transit"]);
    expect(await spots()).toEqual([`${CUP} 包裹1 transit`, `${CUP} 包裹1 transit`, `${LAMP} 包裹1 transit`].sort());
    expect((await logs()).map((l) => l.summary)).toEqual(["信里说发货了，先建好 1 个包裹，等你填单号"]);
    await mail("派送", "DEMOa1", [[CUP, 2], [LAMP, 1]]);
    expect(await seen()).toEqual(["待填｜in_transit"]);
    expect(await arrive(0)).toBe("已签收");
  });

  it("一样东西分两箱发", async () => {
    await mail("确认", "", [[CUP, 3]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 2]]);
    await mail("发货", "DEMOb2", [[CUP, 1]]);
    expect(await seen()).toEqual([`待填｜in_transit｜${CUP} ×2`, `待填｜in_transit｜${CUP} ×1`]);
  });

  it("先收到发货信、后收到确认信，和没有确认信的，都一样", async () => {
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    expect(await seen()).toEqual(["待填｜in_transit"]);
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3 });
    expect(await seen()).toEqual(BOTH);
    const other = "250-9600002-1000002";
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4, no: other });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3, no: other });
    expect(await seen(other)).toEqual(BOTH);
  });

  it("人先记的单，名字和信里一样：发货信来了一样建", async () => {
    await byHand([[CUP, 1], [LAMP, 1]]);
    await mail("发货", "DEMOa1", [[LAMP, 1]]);
    expect(await seen()).toEqual([BOTH[1]]);
  });

  it("人只写了一样、名字自己起的：信里几样都是它，件数对得上就照分；比记的多就不分", async () => {
    const id = await byHand([["DEMO 两样东西", 2]]);
    await db.update(orders).set({ fieldLocks: { itemName: { locked: true, lockedAt: "", lockedBy: "user" } } }).where(eq(orders.id, id));
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3 });
    expect(await seen()).toEqual(["待填｜in_transit｜DEMO 两样东西 ×1", "待填｜in_transit｜DEMO 两样东西 ×1"]);
    await mail("发货", "DEMOc3", [[BOX, 1]], { ago: 2 });
    expect(await seen()).toEqual(["待填｜in_transit", "待填｜in_transit"]);
  });

  it("两封发货信各写一部分钱、没有确认信：加起来列给人看，不自动填", async () => {
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4, more: "总计 900 JPY\n" });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3, more: "总计 1500 JPY\n" });
    const o = await order();
    expect((await mailAmounts(db, [o])).get(o.id)).toMatchObject({ paid: null, maybe: [{ amount: 2400, currency: "JPY", what: "2 封发货信加起来" }], parcels: [900, 1500] });
  });
});

describe("看板里已经有包裹", () => {
  it("人填了单号的那个就是它，不另建；第二个包裹发了再建一个", async () => {
    await byHand([[CUP, 1], [LAMP, 1]], T1);
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`]);
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 2 });
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`, BOTH[1]]);
  });

  it("还写着待发货的，来了发货信就是运输中；人改回去的，再看一遍旧信也不动", async () => {
    await byHand([[CUP, 1]]);
    const { linkPackage } = await import("../../server/services/orders.ts");
    const id = (await order()).id;
    await linkPackage(db, id, { stage: "pending_ship", linkSource: "manual" });
    expect((await order()).status).toBe("待发货");
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    expect(await seen()).toEqual(["待填｜in_transit"]);
    expect((await order()).status).toBe("运输中");
    await correctPackageStage(db, (await boxes())[0]!.id, { toStage: "pending_ship", reason: "DEMO", actor: "user" });
    await packFromMails(db, id);
    expect(await seen()).toEqual(["待填｜pending_ship"]);
  });

  /** 以前读过的信没有记下说的是哪个包裹 */
  const forget = () => db.update(sourceRecords).set({ processResult: sql`${sourceRecords.processResult} - 'packageId'` });
  async function old(first = "DEMOa1") {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 9 });
    const { linkPackage } = await import("../../server/services/orders.ts");
    await linkPackage(db, (await order()).id, { trackingNo: T1, linkSource: "manual" });
    await mail("发货", first, [[CUP, 1]], { ago: 8 });
    await db.delete(orderItemAllocations);
    await db.delete(auditLogs).where(eq(auditLogs.action, MAIL_PARCELS));
    await forget();
  }
  const track = async (ago: number) => db.insert(events).values({ objectType: "package", objectId: (await boxes())[0]!.id, occurredAt: new Date(Date.now() - ago * DAY), summary: "DEMO 已揽收", rawText: "DEMO 已揽收", fingerprint: `f${++n}` } as unknown as typeof events.$inferInsert);

  it("以前的单只登记了一个、信里是两个：说不准是哪个，不猜也不建", async () => {
    await old();
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 2 });
    expect(await seen()).toEqual([`${T1}｜in_transit`]);
  });

  it("看得出轨迹比第二封发货信早的，就是第一个；第二个补建出来", async () => {
    await old();
    await track(7.5);
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 2 });
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`, BOTH[1]]);
  });

  it("人自己加上第二个以后：看轨迹认得出，就照信分好", async () => {
    await old();
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 2 });
    const added = await call(db, "POST", "/api/forwarding/add-package", { trackingNo: T2, orderId: (await order()).id });
    expect(added.json, added.text).toMatchObject({ ok: true, linked: true });
    expect(added.json.filled).toBeUndefined();
    expect(await seen()).toEqual([`${T1}｜in_transit`, `${T2}｜in_transit`]);
    await track(7.5);
    await packFromMails(db, (await order()).id);
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`, `${T2}｜in_transit｜${LAMP} ×1`]);
  });
});

describe("不该建的不建", () => {
  it("人删掉的不再建；删错了再加一个，就是那个", async () => {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3 });
    const id = (await order()).id;
    expect(await unlinkPackageFromOrder(db, id, (await boxes())[1]!.id)).toMatchObject({ ok: true });
    await mail("派送", "DEMOb2", [[LAMP, 1]]);
    expect(await seen()).toEqual([BOTH[0]]);
    const added = await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: T1, stage: "in_transit" });
    expect(added.status, added.text).toBe(201);
    // 还有一个在等单号：填的是它
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`]);
    expect((await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: T2 })).status).toBe(201);
    expect(await seen()).toEqual([`${T1}｜in_transit｜${CUP} ×1`, `${T2}｜in_transit｜${LAMP} ×1`]);
  });

  it("旧信（补拉以前的邮件）不建", async () => {
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 45 });
    expect(await boxes()).toEqual([]);
    expect((await order()).status).toBe("待发货");
  });

  it("没有包裹、人写着「已签收」的旧单：信来了还是已签收，不建包裹", async () => {
    const id = await byHand([[CUP, 1]]);
    await db.update(orders).set({ status: "已签收" }).where(eq(orders.id, id));
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    expect(await boxes()).toEqual([]);
    expect(await order()).toMatchObject({ status: "已签收" });
  });

  it("确认过「全到了」的：晚到的派送信不建；又发货了的建", async () => {
    await byHand([[CUP, 1], [LAMP, 1]], T1);
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    await arrive(0);
    expect(await confirmOrderFulfillment(db, (await order()).id, {})).toMatchObject({ ok: true });
    expect((await order()).status).toBe("已签收");
    await mail("派送", "DEMOb2", [[LAMP, 1]], { ago: -0.001 });
    expect((await order()).status).toBe("已签收");
    expect(await boxes()).toHaveLength(1);
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: -0.001 });
    expect(await seen()).toEqual([`${T1}｜delivered｜${CUP} ×1`, BOTH[1]]);
  });

  it("里面的东西单里没有、比单里还多的，不建", async () => {
    await byHand([[CUP, 1], [LAMP, 1]]);
    await mail("发货", "DEMOa1", [[BOX, 1, null]]);
    await mail("发货", "DEMOb2", [[CUP, 2]]);
    expect(await boxes()).toEqual([]);
  });

  it("标题写着另外几件、正文没列全：不照它分，也不建", async () => {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 1]], { subject: "已发货：“DEMO” 和另外 1 件商品" });
    expect(await boxes()).toEqual([]);
    await mail("发货", "DEMOb2", [[CUP, 1], [LAMP, 1]], { subject: "已发货：“DEMO” 和另外 1 件商品" });
    expect(await seen()).toEqual(["待填｜in_transit"]);
  });

  it("没有编号、也没有单号的信：和以前一样不建", async () => {
    await mail("确认", "", [[CUP, 1]], { ago: 5 });
    await mail("发货", "", [[CUP, 1]]);
    expect(await boxes()).toEqual([]);
  });

  it("人分过包裹的不动、不多建", async () => {
    const id = await byHand([[CUP, 1], [LAMP, 1]], T1);
    const read = await readParcels(db, id);
    if (!read.ok) throw new Error(read.message);
    const item = (name: string) => ({ itemId: read.view.items.find((i) => i.name === name)!.id, quantity: 1 });
    expect(await saveParcels(db, id, { parcels: [{ id: read.view.parcels[0]!.id, items: [item(LAMP)] }, { items: [item(CUP)] }] })).toMatchObject({ ok: true });
    const want = await seen();
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    await mail("发货", "DEMOb2", [[LAMP, 1]]);
    expect(await seen()).toEqual(want);
  });

  it("包裹取消过的不建", async () => {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 4 });
    await correctPackageStage(db, (await boxes())[0]!.id, { toStage: "cancelled", reason: "DEMO", actor: "user" });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 3 });
    expect(await boxes()).toHaveLength(1);
  });

  it("一单拆成两张记的：光看编号不知道是哪张的，不建", async () => {
    await mail("确认", "", [[CUP, 1]], { ago: 5 });
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: `${NO}-2`, items: [{ name: LAMP, quantity: 1 }], actor: "user" });
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    expect(await boxes()).toEqual([]);
    expect(await boxes(`${NO}-2`)).toEqual([]);
  });
});

describe("人补单号", () => {
  const add = (orderId: string, trackingNo: string) => call(db, "POST", "/api/forwarding/add-package", { trackingNo, orderId });

  it("只有一个在等的：「添加包裹」填进它，不多一个；到仓的不改回运输中", async () => {
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    const id = (await order()).id;
    expect((await add(id, T1)).json).toMatchObject({ ok: true, linked: true, filled: true });
    expect(await seen()).toEqual([`${T1}｜in_transit`]);
    // 没有在等的了：另加一个
    expect((await add(id, T2)).json.filled).toBeUndefined();
    expect(await boxes()).toHaveLength(2);
    await db.delete(packages);
    await call(db, "POST", `/api/orders/${id}/packages`, { stage: "at_warehouse" });
    expect((await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: "JD9600000009", stage: "in_transit" })).status).toBe(201);
    expect(await seen()).toEqual(["JD9600000009｜at_warehouse"]);
  });

  it("有几个在等的：不猜，说清楚到哪里填", async () => {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    await mail("发货", "DEMOb2", [[LAMP, 1]]);
    const id = (await order()).id;
    const r = await add(id, T1);
    expect(r.status).toBe(400);
    expect(r.json.message).toBe("这一单有 2 个包裹在等单号，说不准是哪一个。打开这一单，在「包裹和商品」里填到对应的包裹");
    expect((await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: T1 })).status).toBe(409);
    expect(await seen()).toEqual(BOTH);
  });

  it("首页「等填单号」：一个包裹一条；填了、到仓了就没有；帮手看不到", async () => {
    await mail("确认", "", [[CUP, 2], [LAMP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 2]]);
    const today = async () => (await call(db, "GET", "/api/board/today")).json as BoardToday;
    const waiting = async () => (await today()).todos.find((t) => t.kind === "number")!;
    const [a] = await boxes();
    expect(await waiting()).toMatchObject({ total: 1, items: [{ kind: "number", orderId: (await order()).id, packageId: a!.id, title: `${CUP} 等 2 件`, detail: "发货了，还没填单号" }] });
    await mail("发货", "DEMOb2", [[LAMP, 1]]);
    expect((await waiting()).items.map((i) => i.title)).toEqual([`${CUP} 等 2 件`, LAMP]);
    expect((await call(db, "GET", "/api/stock?todo=number&status=all")).json.total).toBe(3);
    expect(todayForRole(await today(), "helper").todos.map((t) => t.kind)).not.toContain("number");
    await setPackageTracking(db, a!.id, { trackingNo: T1, actor: "user" });
    expect((await waiting()).items.map((i) => i.title)).toEqual([LAMP]);
    await correctPackageStage(db, (await boxes())[1]!.id, { toStage: "at_warehouse", reason: "DEMO", actor: "user" });
    expect((await waiting()).total).toBe(0);
  });
});

describe("只有一个包裹，到了就是整单都到了", () => {
  const hand = (parcels: { trackingNo?: string; items: Line[] }[]) => createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, actor: "user", parcels: parcels.map((p) => ({ trackingNo: p.trackingNo ?? null, carrier: "", items: p.items.map(([name, quantity]) => ({ name, quantity, unitPrice: null })) })) });

  it("人填的单、几件一个单号：已签收，库存也都在手", async () => {
    await byHand([[CUP, 2], [LAMP, 1]], T1);
    expect(await arrive(0)).toBe("已签收");
    expect((await spots()).every((s) => s.endsWith("包裹1 inhand"))).toBe(true);
  });

  it("新增订单填了几样的也是；信里只写了一部分、名字对不上，照人填的", async () => {
    await hand([{ trackingNo: T1, items: [[CUP, 2], [LAMP, 1]] }]);
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    expect(await seen()).toEqual([`${T1}｜in_transit`]);
    expect(await arrive(0)).toBe("已签收");
  });

  it("信建的单，没有发货信写着里面是什么：照旧部分签收，等人确认", async () => {
    await mail("确认", "", [[CUP, 1], [LAMP, 1]], { ago: 5 });
    const { linkPackage } = await import("../../server/services/orders.ts");
    await linkPackage(db, (await order()).id, { trackingNo: T1, linkSource: "manual" });
    expect(await arrive(0)).toBe("部分签收");
  });

  it("信里还有一个没登记的包裹：不算到齐", async () => {
    await byHand([[CUP, 1], [LAMP, 1]], T1);
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 45 });
    await db.delete(orderItemAllocations);
    await mail("发货", "DEMOb2", [["DEMO 不认识的东西", 1, null]], { ago: 40 });
    await db.delete(orderItemAllocations);
    expect(await boxes()).toHaveLength(1);
    expect(await arrive(0)).toBe("部分签收");
  });

  it("在「包裹和商品」里改过件数的，也照人的", async () => {
    await mail("确认", "", [[CUP, 1]], { ago: 5 });
    await mail("发货", "DEMOa1", [[CUP, 1]]);
    const id = (await order()).id;
    const read = await readParcels(db, id);
    if (!read.ok) throw new Error(read.message);
    const [item] = read.view.items;
    expect(await saveParcels(db, id, { counts: [{ itemId: item!.id, quantity: 2 }], parcels: [{ id: read.view.parcels[0]!.id, items: [{ itemId: item!.id, quantity: 2 }] }] })).toMatchObject({ ok: true });
    await mail("派送", "DEMOa1", [[CUP, 1]]);
    expect(await seen()).toEqual(["待填｜in_transit"]);
    expect(await arrive(0)).toBe("已签收");
  });
});

describe("照信分：信里的包裹比看板里的多，又说不准哪个是哪个", () => {
  const hint = async () => {
    const o = await order();
    const names = new Map((await db.select().from(orderItems).where(eq(orderItems.orderId, o.id))).map((i) => [i.id, i.name]));
    const list = await boxes();
    return (await mailedBoxes(db, o.id))?.map((b) => [b.packageId ? (list.find((p) => p.id === b.packageId)!.trackingNo ?? "待填") : "新的", ...b.items.map((i) => `${names.get(i.itemId)} ×${i.quantity}`)].join("｜")) ?? null;
  };

  /** 变成升级以前收到这些信的样子：没认过包裹，也没分过、没建过 */
  const asBefore = async () => {
    await db.delete(orderItemAllocations);
    for (const p of await boxes()) if (!p.trackingNo) await db.delete(packages).where(eq(packages.id, p.id));
    await db.delete(auditLogs).where(eq(auditLogs.action, MAIL_PARCELS));
    await db.update(sourceRecords).set({ processResult: sql`${sourceRecords.processResult} - 'packageId'` });
  };

  it("升级以前就来了两封发货信、人只填了一个单号，又没有轨迹：不替人猜，列出来给人核对", async () => {
    const id = await byHand([[CUP, 1], [LAMP, 1]], T1);
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 2 });
    expect(await hint()).toBeNull();
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 2 });
    // 信一封封来的，认得出：先填的单号是先发的那个
    expect(await hint()).toBeNull();
    await asBefore();
    await packFromMails(db, id);
    expect(await seen()).toEqual([`${T1}｜in_transit`]);
    expect(await hint()).toEqual([`${T1}｜${CUP} ×1`, `新的｜${LAMP} ×1`]);
    // 人照着分好了：不再提
    const before = await readParcels(db, id);
    if (!before.ok) throw new Error(before.message);
    const [cup, lamp] = [CUP, LAMP].map((name) => before.view.items.find((i) => i.name === name)!.id);
    const done = await saveParcels(db, id, { parcels: [{ id: before.view.parcels[0]!.id, items: [{ itemId: cup!, quantity: 1 }] }, { trackingNo: "", items: [{ itemId: lamp!, quantity: 1 }] }] });
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(await hint()).toBeNull();
    // 又来第三封：看板里还是两个
    await mail("发货", "DEMOc3", [[BOX, 1]], { ago: 1 });
    await db.insert(orderItems).values({ orderId: id, name: BOX, quantity: 1 });
    expect((await hint())?.at(-1)).toBe(`新的｜${BOX} ×1`);
  });

  it("有几个包裹、还没选里面是什么的，也列；信里有认不得的商品、确认过全到了、取消了的不列", async () => {
    const id = await byHand([[CUP, 1], [LAMP, 1]], T1);
    await db.transaction(async (tx) => { await tx.insert(packages).values({ id: "00000000-0000-4000-8000-0000000000b2", trackingNo: T2, stage: "in_transit" }); await tx.insert(orderPackages).values({ orderId: id, packageId: "00000000-0000-4000-8000-0000000000b2" }); });
    await mail("发货", "DEMOa1", [[CUP, 1]], { ago: 2 });
    await mail("发货", "DEMOb2", [[LAMP, 1]], { ago: 2 });
    expect(await hint()).toEqual([`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×1`]);
    await db.update(orderItems).set({ name: "DEMO 别的东西" }).where(eq(orderItems.name, LAMP));
    expect(await hint()).toBeNull();
    await db.update(orderItems).set({ name: LAMP }).where(eq(orderItems.name, "DEMO 别的东西"));
    await db.update(orders).set({ fulfillmentConfirmedAt: new Date() }).where(eq(orders.id, id));
    expect(await hint()).toBeNull();
    await db.update(orders).set({ fulfillmentConfirmedAt: null, status: "已取消" }).where(eq(orders.id, id));
    expect(await hint()).toBeNull();
  });
});
