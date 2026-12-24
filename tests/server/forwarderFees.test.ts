/** 转运商信里的费用：给建议，点了才记成转运费。单号、金额全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { ForwarderFee } from "../../shared/contracts/forwarderFees.ts";
import type { StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, consolidationPackages, consolidations, costEntries, orderItems, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { call } from "./googleFake.ts";
import { forwarderBill } from "./moneyDemo.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

async function parcel(trackingNo: string, name = "DEMO 杯子", amount = "100") {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", amount, currency: "CNY", status: "运输中", orderedAt: new Date("2026-12-01T04:00:00Z") }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name, quantity: 1 });
  const [p] = await db.insert(packages).values({ carrier: "DEMO", trackingNo, stage: "in_transit" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  return { orderId: o!.id, packageId: p!.id };
}
async function box(...ids: string[]) {
  const [b] = await db.insert(consolidations).values({ status: "packed" }).returning();
  await db.insert(consolidationPackages).values(ids.map((packageId) => ({ consolidationId: b!.id, packageId, role: "inbound" })));
  return b!.id;
}
async function mail(body: string, o: { subject?: string; from?: string | null; status?: string } = {}) {
  const [r] = await db.insert(sourceRecords).values({
    source: "qq_mail", externalId: `f${++n}`, dedupeKey: `f${n}`, receivedAt: new Date(Date.UTC(2026, 11, 2, 0, n)), subject: o.subject ?? "货物已准备好派送", sender: o.from === undefined ? "Buy&Ship <notify@buyandship.example>" : o.from,
    rawText: body, processStatus: o.status ?? "processed", processResult: { action: "order_updated" },
  }).returning();
  return r!.id;
}
const list = async () => (await call(db, "GET", "/api/tidy/forwarder-fees")).json.items as ForwarderFee[];
const post = (body: unknown) => call(db, "POST", "/api/tidy/forwarder-fees", body);
const T1 = "TBA9001002001";
const T2 = "TBA9001002002";

describe("建议", () => {
  it("一个包裹：列出单号、重量、金额；记了以后成本跟着变，不再列", async () => {
    const p = await parcel(T1);
    const id = await mail(`运单号 ${T1}\n计费重量 1.2 kg\n应付金额 CNY 85`);
    expect(await list()).toEqual([{
      mailId: id, day: "2026-12-02", kind: "shipped", forwarder: "Buy&Ship", subject: "货物已准备好派送", trackingNos: [T1], weightText: "1.2 kg", amount: "85", currency: "CNY",
      orderIds: [p.orderId], packageIds: [p.packageId], name: "DEMO 杯子", reason: null, note: null,
    }]);
    // 只是看，不会自己记账
    expect(await db.select().from(costEntries)).toHaveLength(0);
    expect((await post({ apply: [id] })).json).toEqual({ ok: true, added: 1, skipped: 0 });
    expect(await db.select().from(costEntries)).toMatchObject([{ kind: "forwarding_fee", scopeType: "package", scopeId: p.packageId, amount: "85.0000", currency: "CNY", note: "Buy&Ship邮件 · 1.2 kg" }]);
    expect(((await call(db, "GET", "/api/stock")).json as StockPage).units).toMatchObject([{ cost: { total: "185.00" } }]);
    expect(await list()).toEqual([]);
    expect((await post({ apply: [id] })).status).toBe(409);
    expect(await db.select().from(costEntries)).toHaveLength(1);
  });

  it("几个包裹正好是一箱：记在箱子上，照原来的规则分摊", async () => {
    const [a, b] = [await parcel(T1, "DEMO A", "300"), await parcel(T2, "DEMO B", "100")];
    const boxId = await box(a.packageId, b.packageId);
    const id = await mail(`入库包裹: ${T1}, ${T2}\n费用: CNY 80`);
    expect(await list()).toMatchObject([{ reason: null, name: "DEMO A 等 2 种" }]);
    expect((await post({ apply: [id] })).json.added).toBe(1);
    expect(await db.select().from(costEntries)).toMatchObject([{ scopeType: "consolidation", scopeId: boxId }]);
    const units = ((await call(db, "GET", "/api/stock")).json as StockPage).units;
    expect(units.map((u) => u.cost!.total).sort()).toEqual(["120.00", "360.00"]);
  });

  it("对不上的写明原因，不能记", async () => {
    const [a, b, c] = [await parcel(T1), await parcel(T2), await parcel("TBA9001002003")];
    const loose = await mail(`入库包裹: ${T1}, ${T2}\n费用: CNY 80`);
    const unknown = await mail("运单号 TBA9009009009\n费用: CNY 81");
    const none = await mail("您的货物\n费用: CNY 82");
    const vague = await mail(`运单号 ${T1}\n合计 ¥83`);
    const why = new Map((await list()).map((f) => [f.mailId, f.reason]));
    expect(why.get(loose)).toContain("2 个包裹");
    expect(why.get(unknown)).toContain("找不到包裹");
    expect(why.get(none)).toContain("没写单号");
    expect(why.get(vague)).toContain("看不出是哪种钱");
    for (const id of [loose, unknown, none, vague]) expect((await post({ apply: [id] })).status).toBe(400);
    // 三个合成一箱、信里只说到两个：还是不能记
    await box(a.packageId, b.packageId, c.packageId);
    expect((await list()).find((f) => f.mailId === loose)!.reason).toContain("不是正好一箱");
    expect(await db.select().from(costEntries)).toHaveLength(0);
  });

  it("有一封记不了，整批都不记", async () => {
    await parcel(T1);
    const good = await mail(`运单号 ${T1}\n费用: CNY 80`);
    const bad = await mail("运单号 TBA9009009009\n费用: CNY 81");
    expect((await post({ apply: [good, bad] })).status).toBe(400);
    expect(await db.select().from(costEntries)).toHaveLength(0);
    expect(await list()).toHaveLength(2);
  });

  it("手动记过同一笔的不列；记过别的数的提醒一句", async () => {
    const a = await parcel(T1);
    const b = await parcel(T2);
    await db.insert(costEntries).values([{ kind: "forwarding_fee", scopeType: "package", scopeId: a.packageId, amount: "80", currency: "CNY", paidAt: new Date() }, { kind: "forwarding_fee", scopeType: "package", scopeId: b.packageId, amount: "60", currency: "CNY", paidAt: new Date() }]);
    await mail(`运单号 ${T1}\n费用: CNY 80`);
    await mail(`运单号 ${T2}\n费用: CNY 80`);
    expect(await list()).toMatchObject([{ packageIds: [b.packageId], reason: null, note: "这里已经记过一笔转运费 60 CNY，确认不是同一笔再记" }]);
  });

  it("信里还有看板里没有的单号：能记，但提醒确认", async () => {
    await parcel(T1);
    await mail(`入库包裹: ${T1}, ${T2}\n费用: CNY 80`);
    const [f] = await list();
    expect(f).toMatchObject({ trackingNos: [T1], reason: null });
    expect(f!.note).toContain(T2);
  });

  it("待付款和已发出两封说的是同一笔：只列新的那封，点「不用记」后另一封也不冒出来", async () => {
    await parcel(T1);
    await mail(`运单号 ${T1}\n应付金额 CNY 80`, { subject: "集运订单待付款" });
    const later = await mail(`运单号 ${T1}\n费用 CNY 80`);
    expect((await list()).map((f) => f.mailId)).toEqual([later]);
    expect((await post({ skip: [later] })).json).toEqual({ ok: true, added: 0, skipped: 1 });
    expect(await list()).toEqual([]);
    expect(await db.select().from(costEntries)).toHaveLength(0);
    expect((await db.select().from(auditLogs)).filter((l) => l.action === "forwarder_fee.skip")).toHaveLength(1);
  });

  it("到仓信说一个包裹、发出信说一整箱，钱一样：是同一笔，只留能记的新那封；处理过后另一封也不冒出来", async () => {
    const [a, b] = [await parcel(T1), await parcel(T2)];
    const boxId = await box(a.packageId, b.packageId);
    const first = await mail(`运单号 ${T1}\n应付金额 CNY 80`, { subject: "集运订单待付款" });
    const whole = await mail(`入库包裹: ${T1}, ${T2}\n费用: CNY 80`);
    expect((await list()).map((f) => f.mailId)).toEqual([whole]);
    expect((await post({ apply: [first] })).status).toBe(409);
    expect((await post({ skip: [whole] })).json.skipped).toBe(1);
    expect(await list()).toEqual([]);
    await db.update(sourceRecords).set({ processResult: {} });
    expect((await post({ apply: [whole] })).json.added).toBe(1);
    expect(await list()).toEqual([]);
    expect(await db.select().from(costEntries)).toMatchObject([{ scopeType: "consolidation", scopeId: boxId, amount: "80.0000" }]);
  });

  it("钱一样、新的那封还不能记（没合箱）：留能记的那封", async () => {
    await parcel(T1);
    await parcel(T2);
    const one = await mail(`运单号 ${T1}\n费用 CNY 80`);
    await mail(`入库包裹: ${T1}, ${T2}\n费用: CNY 80`);
    expect(await list()).toMatchObject([{ mailId: one, reason: null }]);
  });

  it("同一个包裹两封信钱不一样：都列，旧的写明有更新的一封；新的记了以后，旧的提醒已经记过", async () => {
    await parcel(T1);
    const old = await mail(`运单号 ${T1}\n费用 CNY 72`);
    const later = await mail(`运单号 ${T1}\n费用 CNY 75`);
    expect(await list()).toMatchObject([{ mailId: later, amount: "75", note: null }, { mailId: old, amount: "72", note: "同一个包裹，2026-12-02 又来了一封写 75 CNY，多半以新的为准，别记两笔" }]);
    await post({ apply: [later] });
    expect(await list()).toMatchObject([{ mailId: old, note: "这里已经记过一笔转运费 75 CNY，确认不是同一笔再记" }]);
  });

  it("不同的包裹钱一样：是两笔，都列", async () => {
    await parcel(T1);
    await parcel(T2);
    await mail(`运单号 ${T1}\n费用 CNY 80`);
    await mail(`运单号 ${T2}\n费用 CNY 80`);
    expect((await list()).map((f) => f.note)).toEqual([null, null]);
  });

  it("广告、没写钱的、亚马逊的、别人的信不列", async () => {
    await parcel(T1);
    await mail(`运单号 ${T1}\n应付金额 CNY 80`, { subject: "集运运费限时 8 折优惠" });
    await mail(`运单号 ${T1}\n重量 1 kg`, { subject: "货件已到达海外仓库" });
    await mail(`运单号 ${T1}\n合计 CNY 80`, { subject: "已发货：转运包", from: "shipment-tracking@amazon.co.jp" });
    await mail(`运单号 ${T1}\n合计 CNY 80`, { from: "noreply@courier.example" });
    expect(await list()).toEqual([]);
  });

  describe("以前存下的「已发出」信：没有发件人，正文里才有转运商的网址", () => {
    const old = { subject: "货物已準備好派送", from: null };

    it("一箱两个包裹：70 CNY 记在箱子上；派送单号登记过也不影响", async () => {
      const [a, b] = [await parcel(T1, "DEMO A"), await parcel(T2, "DEMO B")];
      const boxId = await box(a.packageId, b.packageId);
      await parcel("EX000900001HK", "DEMO 合箱后的");
      const id = await mail(forwarderBill([T1, T2], 70), old);
      expect(await list()).toMatchObject([{ mailId: id, kind: "shipped", forwarder: "Buy&Ship", amount: "70", currency: "CNY", trackingNos: [T1, T2], weightText: "3 磅", reason: null, note: null }]);
      expect((await post({ apply: [id] })).json.added).toBe(1);
      expect(await db.select().from(costEntries)).toMatchObject([{ scopeType: "consolidation", scopeId: boxId, amount: "70.0000", currency: "CNY" }]);
      expect(await list()).toEqual([]);
    });

    it("两个数不一样：列出来，但不能记", async () => {
      await parcel(T1);
      const id = await mail(forwarderBill([T1], 70, 60), old);
      expect(await list()).toMatchObject([{ amount: null, reason: expect.stringContaining("不一样") }]);
      expect((await post({ apply: [id] })).status).toBe(400);
    });

    it("只有网址、版式对不上，或者只有版式、没有网址：不认", async () => {
      await parcel(T1);
      await mail(`运单号 ${T1}\n运费 CNY 80\nhttps://www.buyandship.cn/demo`, old);
      await mail(forwarderBill([T1], 70).replace("https://www.buyandship.cn/demo", ""), old);
      await mail(forwarderBill([T1], 71).replace("https://www.buyandship.cn/demo", "service@buyandship.cn"), old);
      await mail(forwarderBill([T1], 72), { ...old, from: "auto-confirm@amazon.co.jp" });
      expect(await list()).toEqual([]);
    });
  });

  it("空的、不认识的请求", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ apply: ["x"] })).status).toBe(409);
  });
});

it("帮手看不到也记不了", async () => {
  await parcel(T1);
  const id = await mail(`运单号 ${T1}\n费用: CNY 80`);
  await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
    expect((await call(db, "GET", "/api/tidy/forwarder-fees")).status).toBe(403);
    expect((await post({ apply: [id] })).status).toBe(403);
  });
  expect(await db.select().from(costEntries)).toHaveLength(0);
});
