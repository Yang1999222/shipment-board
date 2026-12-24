/** 同一个订单号有几张单时来信写到哪张；对着已经合掉的单点保存。数据全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orderPackages, orders, packages, reviewItems, sourceRecords, tags, tasks } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest.ts";
import { call } from "./googleFake.ts";

const NO = "250-9300001-1000001";
const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
const [T1, T2, T3] = ["JD9300000001", "JD9300000002", "JD9300000003"] as const;
let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  n = 0;
}, 60_000);
afterEach(async () => {
  delete process.env.MAIL_TRUSTED_SENDERS;
  await client.close();
});

async function order(orderNo: string, name: string, o: { no?: string; amount?: string | null } = {}) {
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "JPY", amount: o.amount === undefined ? "1000" : o.amount, status: "待发货" }).returning();
  await db.insert(orderItems).values({ orderId: row!.id, name, quantity: 1 });
  if (o.no) {
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: o.no, stage: "pending_ship" }).returning();
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: p!.id });
  }
  return row!.id;
}
/** 合并键干净的 a，和写法不同的 b */
const pair = async (a: Parameters<typeof order>[2] = {}, b: Parameters<typeof order>[2] = {}, name = LAMP) => ({ a: await order(NO, CUP, a), b: await order(`订单编号 ${NO}`, name, b) });
async function mail(subject: string, lines: string[]) {
  const key = `m${++n}`;
  const [row] = await db.insert(sourceRecords).values({ source: "qq_mail", externalId: key, dedupeKey: key, receivedAt: new Date(Date.UTC(2026, 11, 5, n)), sender: "auto-confirm@amazon.co.jp", subject, rawText: ["Amazon.co.jp", `注文番号: ${NO}`, ...lines].join("\n"), classification: "order", processStatus: "pending" }).returning();
  return { id: row!.id, r: (await processSourceRecord(db, row!.id)) as { ok: boolean; action?: string; orderId?: string } };
}
const item = (name: string, price: string) => ["", `* ${name}`, "数量: 1", `${price} JPY`];
const shipped = (no: string | null, ...names: string[]) => mail(`発送のお知らせ｜${NO}`, ["発送", ...(no ? [`追跡番号: ${no}`, "配送業者: 京东"] : []), ...names.flatMap((x) => item(x, "2,000")), "", "合計: JPY 2000"]);
const state = async (id: string) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  return {
    amount: o!.amount && Number(o!.amount),
    items: (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => `${i.name}×${i.quantity} ${i.unitPrice ?? "-"}`),
    boxes: (await db.select({ no: packages.trackingNo, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id))).map((p) => `${p.no} ${p.stage}`),
  };
};
const queue = () => db.select().from(reviewItems);

describe("同一个订单号有几张单时来信", () => {
  it("快递单号认得出：只更新那一张的物流，金额、商品、另一张都不动", async () => {
    const { a, b } = await pair({ no: T1 }, { no: T2 });
    const was = await state(a);
    expect((await shipped(T2, LAMP, CUP)).r).toMatchObject({ action: "order_updated", orderId: b });
    expect(await state(a)).toEqual(was);
    expect(await state(b)).toEqual({ amount: 1000, items: [`${LAMP}×1 -`], boxes: [`${T2} in_transit`] });
    expect(await db.select().from(packages)).toHaveLength(2);
    expect(await queue()).toEqual([]);
  });

  it("打开单子看详情：不会按邮件把它改成另一张的商品名", async () => {
    const { a, b } = await pair({ no: T1 }, { no: T2 });
    await shipped(T1, CUP);
    for (const id of [a, b, b]) await call(db, "GET", `/api/orders/${id}`);
    expect([(await state(a)).items, (await state(b)).items]).toEqual([[`${CUP}×1 -`], [`${LAMP}×1 -`]]);
  });

  it("两张单共用一个包裹：两张都更新，不多建包裹", async () => {
    const { a, b } = await pair({ no: T1 });
    await db.insert(orderPackages).values({ orderId: b, packageId: (await db.select().from(packages))[0]!.id });
    await shipped(T1);
    expect([(await state(a)).boxes, (await state(b)).boxes]).toEqual([[`${T1} in_transit`], [`${T1} in_transit`]]);
    expect(await db.select().from(packages)).toHaveLength(1);
  });

  it("新的快递单号、商品名只和一张对得上：包裹挂到那一张，空着的金额和标价也不写", async () => {
    const { a, b } = await pair({ amount: null }, { amount: null });
    expect((await shipped(T3, LAMP)).r).toMatchObject({ action: "order_updated", orderId: b });
    expect(await state(b)).toEqual({ amount: null, items: [`${LAMP}×1 -`], boxes: [`${T3} in_transit`] });
    expect(await state(a)).toEqual({ amount: null, items: [`${CUP}×1 -`], boxes: [] });
  });

  it.each([["两张是同一样商品", CUP, [CUP]], ["信里没写商品", LAMP, []], ["信里两样各在一张上", LAMP, [CUP, LAMP]]])("认不出（%s）：哪张都不写，进核实队列，原因写明", async (_, second, names) => {
    const { a, b } = await pair({}, {}, second);
    const was = [await state(a), await state(b)];
    const { id, r } = await shipped(T3, ...names);
    expect(r.action).toBe("review_enqueued");
    expect([await state(a), await state(b)]).toEqual(was);
    const [q] = await queue();
    expect(q).toMatchObject({ reason: "same_order_unclear", sourceRecordId: id });
    expect((q!.candidates as { id: string }[]).map((c) => c.id).sort()).toEqual([a, b].sort());
    // 再处理、当成没处理过重来，都还是那一条
    await processSourceRecord(db, id);
    await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, id));
    await processSourceRecord(db, id);
    expect(await queue()).toHaveLength(1);
    expect((await db.select().from(tasks)).filter((t) => t.objectType === "review_item")).toHaveLength(1);
  });

  it("整单确认信：哪张都不写，也不进核实队列，记成已处理", async () => {
    const { a, b } = await pair({ amount: null }, { amount: null });
    const was = [await state(a), await state(b)];
    const { id } = await mail(`ご注文の確認 ${NO}`, ["ご注文の確認", ...item(CUP, "1,000"), ...item(LAMP, "2,000"), "", "合計: JPY 3000"]);
    expect([await state(a), await state(b)]).toEqual(was);
    expect(await queue()).toEqual([]);
    const [s] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, id));
    expect([s!.processStatus, (s!.processResult as { action: string }).action]).toEqual(["processed", "order_known"]);
  });

  it("发件人不在白名单：照旧进核实队列，不写", async () => {
    process.env.MAIL_TRUSTED_SENDERS = "example.org";
    const { b } = await pair({ no: T1 }, { no: T2 });
    const was = await state(b);
    await shipped(T2);
    expect(await state(b)).toEqual(was);
    expect((await queue()).map((q) => q.reason)).toEqual(["untrusted_sender"]);
  });

  it("只有一张单：和以前一样，确认信写金额、补标价和商品，发货信挂包裹", async () => {
    const a = await order(NO, CUP, { amount: "900" });
    await mail(`ご注文の確認 ${NO}`, ["ご注文の確認", ...item(CUP, "1,000"), ...item(LAMP, "2,000"), "", "合計: JPY 3000"]);
    expect((await shipped(T1)).r).toMatchObject({ action: "order_updated", orderId: a });
    const now = await state(a);
    expect({ ...now, items: now.items.map((x) => x.replace(".0000", "")).sort() }).toEqual({ amount: 3000, items: [`${CUP}×1 1000`, `${LAMP}×1 2000`].sort(), boxes: [`${T1} in_transit`] });
    expect(await queue()).toEqual([]);
  });
});

describe("对着已经合掉的单点保存（页面还没刷新）", () => {
  it("每个入口都不报成功，说明已经合并到另一张；什么都没写进去", async () => {
    const { a, b } = await pair({ no: T1 }, { no: T2 });
    const [tag] = await db.insert(tags).values({ name: "DEMO 甲", nameKey: "demo 甲" }).returning();
    const [it0] = await db.select().from(orderItems).where(eq(orderItems.orderId, b));
    const [p0] = await db.select().from(packages).where(eq(packages.trackingNo, T2));
    expect((await call(db, "POST", "/api/orders/merge", { keepId: a, dropIds: [b] })).status).toBe(200);
    const before = [await state(a), (await db.select().from(auditLogs)).length, (await db.select().from(packages)).length];
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const tries: [string, string, object][] = [
      ["PATCH", "", { notes: "人写的" }],
      ["PATCH", "", { itemName: "改名" }],
      ["POST", "/remark", { remark: "备注" }],
      ["PUT", "/fx-rate", { rate: "0.05" }],
      ["PUT", "/points", { pointsUsed: 10 }],
      ["PUT", "/tags", { tagIds: [tag!.id] }],
      ["PUT", "/category", { categoryId: null }],
      ["POST", "/eta/restore", {}],
      ["PUT", "/allocations", { allocations: [{ orderItemId: it0!.id, packageId: p0!.id, quantity: 1 }] }],
      ["POST", "/packages", { carrier: "京东", trackingNo: T3 }],
      ["POST", "/confirm-fulfillment", {}],
      ["POST", "/confirm-fulfillment/undo", {}],
      ["POST", "/cancel", {}],
    ];
    const said: Record<string, unknown> = {};
    for (const [method, path, body] of tries) {
      const r = await call(db, method, `/api/orders/${b}${path}`, body);
      said[`${method} ${path}`] = r.status < 400 || r.json.ok !== false ? `报了成功 ${r.status}` : r.json.message;
    }
    const task = await call(db, "POST", "/api/tasks", { title: "催发货", objectType: "order", objectId: b });
    said.task = task.status < 400 ? "报了成功" : task.json.message;
    const image = await call(db, "POST", "/api/images", { orderId: b, kind: "product", data: png });
    said.image = image.status < 400 ? "报了成功" : "没成";
    for (const [k, v] of Object.entries(said)) expect(v, k).toBe(k === "image" ? "没成" : "这一单刚被合并到另一张，刷新看看");
    expect([await state(a), (await db.select().from(auditLogs)).length, (await db.select().from(packages)).length]).toEqual(before);
  });

  it("本来就没有的单，还是说订单不存在", async () => {
    const r = await call(db, "PATCH", "/api/orders/00000000-0000-4000-8000-000000000000", { notes: "x" });
    expect([r.status, r.json.message]).toEqual([404, "订单不存在"]);
  });
});
