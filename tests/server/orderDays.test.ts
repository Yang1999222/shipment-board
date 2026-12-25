/** 下单日期空着的单：从下单确认信的收信时间记上。单号、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, fxRates, orders, sourceRecords } from "../../server/db/schema.ts";
import { fillOrderDays } from "../../server/services/mailIngest/orderDays.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { patchOrderFields } from "../../server/services/orders/writes.ts";
import { fillOrderDaysByNo } from "../../server/services/orders/fillDays.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  return client.close();
});

const A = "250-0000001-0000001";
const B = "250-0000002-0000002";
const at = (day: string) => new Date(`${day}T03:00:00Z`);
const order = async (no: string | null, x: { orderedAt?: Date; platform?: string } = {}) => (await db.insert(orders).values({ platform: x.platform ?? "Amazon.co.jp", orderNo: no, status: "运输中", orderedAt: x.orderedAt }).returning())[0]!.id;
type Mail = { subject?: string; from?: string; source?: string; no?: string; body?: string; day: string };
const row = (m: Mail) => ({ source: m.source ?? "qq_mail", externalId: `m${++n}`, receivedAt: at(m.day), subject: m.subject ?? "已订购：“DEMO 杯子”", sender: m.from ?? "auto-confirm@amazon.co.jp", rawText: m.body ?? `感谢您的订购\n订单编号\n${m.no ?? A}\n* DEMO 杯子\n数量: 1\n1200 JPY\n总价 1200 JPY\n` });
/** 以前处理过的信 */
const old = async (m: Mail) => void (await db.insert(sourceRecords).values({ ...row(m), dedupeKey: `m${n}`, processStatus: "processed", processResult: { action: "order_updated" } }));
const dayOf = async (id: string) => (await db.select({ d: orders.orderedAt }).from(orders).where(eq(orders.id, id)))[0]!.d?.toISOString().slice(0, 10) ?? null;

describe("补旧单", () => {
  it("有确认信的记上，留一条记录；再跑一遍什么都不动", async () => {
    const id = await order(A);
    await old({ day: "2026-12-03" });
    expect(await fillOrderDays(db)).toBe(1);
    expect(await dayOf(id)).toBe("2026-12-03");
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.objectId, id), eq(auditLogs.action, "order.mail_day")));
    expect(logs.map((l) => l.summary)).toEqual(["从订单确认信记上下单日期 2026-12-03"]);
    expect(await fillOrderDays(db)).toBe(0);
  });
  it("确认信重发过的，用最早那封", async () => {
    const id = await order(A);
    await old({ day: "2026-12-05" });
    await old({ day: "2026-12-03" });
    await fillOrderDays(db);
    expect(await dayOf(id)).toBe("2026-12-03");
  });
  it("一封信写了两个订单号，两单都记；拆成「-2」的跟着整单", async () => {
    const ids = [await order(A), await order(`${A}-2`), await order(`订单编号 ${B}`)];
    await old({ day: "2026-12-03", body: `感谢您的订购\n订单编号 ${A}\n* DEMO 杯子\n数量: 1\n1200 JPY\n订单编号 ${B}\n* DEMO 灯\n数量: 1\n800 JPY\n` });
    expect(await fillOrderDays(db)).toBe(3);
    for (const id of ids) expect(await dayOf(id)).toBe("2026-12-03");
  });
  it("发货信、转发的、手动粘贴的、不可信的发件人都不算", async () => {
    vi.stubEnv("MAIL_TRUSTED_SENDERS", "amazon.co.jp");
    const id = await order(A);
    await old({ day: "2026-12-04", subject: "已发货：“DEMO 杯子”", from: "shipment-tracking@amazon.co.jp" });
    await old({ day: "2026-12-04", subject: "Fwd: 已订购：“DEMO 杯子”" });
    await old({ day: "2026-12-04", subject: "转发：已订购：“DEMO 杯子”" });
    await old({ day: "2026-12-04", subject: "Re: Fwd: 已订购：“DEMO 杯子”" });
    await old({ day: "2026-12-04", source: "manual" });
    await old({ day: "2026-12-04", from: "someone@example.com" });
    expect(await fillOrderDays(db)).toBe(0);
    expect(await dayOf(id)).toBeNull();
  });
  it("延误、付款没成、换货这类信，标题像确认信也不算", async () => {
    const id = await order(A);
    for (const subject of ["Delivery estimate update for your Amazon.co.uk order of “DEMO cup”", "Payment declined for your order of “DEMO cup”", "Replacement ordered: “DEMO cup”", "Return for your order of “DEMO cup”", "【重要】ご注文の確認 お支払い方法の変更のお願い", "Verzögerung: Ihre Bestellung"]) await old({ day: "2026-12-04", subject });
    expect(await fillOrderDays(db)).toBe(0);
    expect(await dayOf(id)).toBeNull();
  });
  it("商品名里有这些字的照认", async () => {
    const id = await order(A);
    await old({ day: "2026-12-04", subject: "Ordered: “DEMO Payment Terminal Replacement Strap”" });
    expect(await fillOrderDays(db)).toBe(1);
    expect(await dayOf(id)).toBe("2026-12-04");
  });
  it("信比录入这一单还晚的，说的不是这次下单，不记", async () => {
    const [a, b] = [await order(A), await order(B)];
    await db.update(orders).set({ createdAt: at("2026-12-04") });
    await old({ day: "2026-12-18", body: `感谢您的订购\n订单编号 ${A}\n* DEMO 杯子\n数量: 1\n1200 JPY\n` });
    await old({ day: "2026-12-04", no: B });
    expect(await fillOrderDays(db)).toBe(1);
    expect([await dayOf(a), await dayOf(b)]).toEqual([null, "2026-12-04"]);
  });
  it("补拉到更早的确认信，往前改；人改过的、粘贴来的不动", async () => {
    const [a, b, c] = [await order(A), await order(B), await order("250-0000003-0000003")];
    for (const no of [A, B]) await old({ day: "2026-12-20", no });
    await fillOrderDays(db);
    expect(await fillOrderDaysByNo(db, [{ orderNo: "250-0000003-0000003", day: "2026-12-10" }])).toMatchObject({ changed: 1 });
    const v = (await db.select({ v: orders.rowVersion }).from(orders).where(eq(orders.id, b)))[0]!.v;
    expect((await patchOrderFields(db, b, { orderedAt: "2026-12-20", rowVersion: v } as never)).ok).toBe(true);
    for (const no of [A, B, "250-0000003-0000003"]) await old({ day: "2026-12-03", no });
    expect(await fillOrderDays(db)).toBe(1);
    expect([await dayOf(a), await dayOf(b), await dayOf(c)]).toEqual(["2026-12-03", "2026-12-20", "2026-12-10"]);
  });
  it("记的是北京的日期：半夜来的信，哪里看都是同一天", async () => {
    const id = await order(A);
    await db.insert(sourceRecords).values({ ...row({ day: "2026-12-03" }), receivedAt: new Date("2026-12-02T17:30:00Z"), dedupeKey: `m${n}`, processStatus: "processed", processResult: {} });
    await fillOrderDays(db);
    expect(await dayOf(id)).toBe("2026-12-03");
  });
  it("已经有日期的、人清空过的都不动", async () => {
    const has = await order(A, { orderedAt: at("2026-11-20") });
    const cleared = await order(B, { orderedAt: at("2026-11-20") });
    const v = (await db.select({ v: orders.rowVersion }).from(orders).where(eq(orders.id, cleared)))[0]!.v;
    expect((await patchOrderFields(db, cleared, { orderedAt: null, rowVersion: v } as never)).ok).toBe(true);
    await old({ day: "2026-12-03" });
    await old({ day: "2026-12-03", no: B });
    expect(await fillOrderDays(db)).toBe(0);
    expect([await dayOf(has), await dayOf(cleared)]).toEqual(["2026-11-20", null]);
  });
});

describe("新来的信", () => {
  const fresh = async (m: Mail) => {
    const r = await upsertSourceRecord(db, row(m));
    if (!r.inserted) throw new Error("没存进去");
    expect((await processSourceRecord(db, r.record.id)).ok).toBe(true);
  };
  it("确认信建的单，下单日就是收信那天", async () => {
    await fresh({ day: "2026-12-03" });
    const all = await db.select({ id: orders.id }).from(orders);
    expect(all).toHaveLength(1);
    expect(await dayOf(all[0]!.id)).toBe("2026-12-03");
  });
  it("先来发货信建了单，确认信后到也补上", async () => {
    await fresh({ day: "2026-12-05", subject: "已发货：“DEMO 杯子”", from: "shipment-tracking@amazon.co.jp" });
    const [o] = await db.select({ id: orders.id }).from(orders);
    expect(await dayOf(o!.id)).toBeNull();
    await fresh({ day: "2026-12-03" });
    expect(await dayOf(o!.id)).toBe("2026-12-03");
  });
});

describe("粘贴订单页认出来的下单日期", () => {
  it("按订单号记给空着的单；有日期的、对不上的不动，数说清楚", async () => {
    const [a, a2, b] = [await order(A), await order(`${A}-2`), await order(B, { orderedAt: at("2026-11-20") })];
    expect(await fillOrderDaysByNo(db, [{ orderNo: A, day: "2026-12-01" }, { orderNo: B, day: "2026-12-01" }, { orderNo: "250-0000009-0000009", day: "2026-12-01" }])).toMatchObject({ ok: true, changed: 2 });
    expect([await dayOf(a), await dayOf(a2), await dayOf(b)]).toEqual(["2026-12-01", "2026-12-01", "2026-11-20"]);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.objectId, a), eq(auditLogs.action, "order.fill_day")));
    expect(log!.summary).toBe("从粘贴的订单页记上下单日期 2026-12-01");
  });
  it("日期不对、空的都拒绝，一单都不写；还没到的日子只跳过那一单", async () => {
    const a = await order(A);
    for (const day of ["2026-13-01", "2026-02-30", "昨天", ""]) expect(await fillOrderDaysByNo(db, [{ orderNo: A, day }])).toMatchObject({ ok: false });
    expect(await fillOrderDaysByNo(db, [])).toMatchObject({ ok: false });
    expect(await dayOf(a)).toBeNull();
    const b = await order(B);
    expect(await fillOrderDaysByNo(db, [{ orderNo: A, day: "2099-01-01" }, { orderNo: B, day: "2026-12-01" }])).toMatchObject({ ok: true, changed: 1 });
    expect([await dayOf(a), await dayOf(b)]).toEqual([null, "2026-12-01"]);
  });
  it("记上以后，在后台去取那天的汇率", async () => {
    const id = await order(A);
    await db.update(orders).set({ amount: "1000", currency: "JPY" }).where(eq(orders.id, id));
    const asked: string[] = [];
    vi.stubEnv("FX_REFRESH", "1");
    vi.stubGlobal("fetch", async (url: string) => (asked.push(String(url)), new Response(JSON.stringify({ rates: { "2026-10-05": { CNY: 7, JPY: 140 } } }), { headers: { "Content-Type": "application/json" } })));
    expect((await call(db, "POST", "/api/stock/order-days", { items: [{ orderNo: A, day: "2026-10-05" }] })).json).toMatchObject({ changed: 1 });
    await vi.waitFor(async () => expect((await db.select().from(fxRates)).map((r) => r.day)).toContain("2026-10-05"), 5000);
    expect(asked[0]).toMatch(/2026-(09|10)-\d\d\.\./);
  });
  it("走接口也一样；帮手不能记", async () => {
    const a = await order(A);
    const body = { items: [{ orderNo: A, day: "2026-12-01" }] };
    expect((await runAs({ ...LOCAL_IDENTITY, role: "helper" }, () => call(db, "POST", "/api/stock/order-days", body))).status).toBe(403);
    expect(await dayOf(a)).toBeNull();
    expect((await call(db, "POST", "/api/stock/order-days", body)).json).toMatchObject({ ok: true, changed: 1 });
    expect(await dayOf(a)).toBe("2026-12-01");
  });
});
