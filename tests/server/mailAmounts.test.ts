/** 邮件里写了实付、订单还空着：自动补；拿不准的只给线索。单号、金额、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import type { BoardToday, StockPage, UnpricedOrders } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, fxRates, orderItems, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { orderNoKey } from "../../shared/domain/orderNo.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { invalidateFxIndex } from "../../server/services/fxRates.ts";
import { backfillMailAmounts } from "../../server/services/mailIngest/amounts.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { patchOrderFields } from "../../server/services/orders/writes.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const A = "250-0000001-0000001";
const B = "250-0000002-0000002";
type New = { no?: string | null; platform?: string; qty?: number; amount?: string; currency?: string; status?: string; boxes?: number };
async function order(x: New = {}) {
  const [o] = await db.insert(orders).values({ platform: x.platform ?? "Amazon.co.jp", orderNo: x.no === undefined ? A : x.no, amount: x.amount, currency: x.currency, status: x.status ?? "运输中", orderedAt: new Date("2026-12-01T04:00:00Z") }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 杯子", quantity: x.qty ?? 1 });
  for (let i = 0; i < (x.boxes ?? 0); i++) {
    const [p] = await db.insert(packages).values({ carrier: "DEMO", trackingNo: `DEMO00000${++n}` }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  }
  return o!.id;
}
type Mail = { subject?: string; from?: string; body: string; orderId?: string; status?: string };
/** 装成升级前处理过的信：没有读过金额的记号 */
async function old(m: Mail) {
  const [r] = await db.insert(sourceRecords).values({
    source: "qq_mail", externalId: `m${++n}`, dedupeKey: `m${n}`, receivedAt: new Date(Date.UTC(2026, 11, 2, 0, n)), subject: m.subject ?? "已发货：“DEMO 杯子”", sender: m.from ?? "shipment-tracking@amazon.co.jp",
    rawText: m.body, processStatus: m.status ?? "processed", processResult: { action: "order_updated", ...(m.orderId ? { orderId: m.orderId } : {}) },
  }).returning();
  return r!.id;
}
async function fresh(m: Mail) {
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `m${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 2, 0, n)), subject: m.subject ?? "已发货：“DEMO 杯子”", sender: m.from ?? "shipment-tracking@amazon.co.jp", rawText: m.body });
  if (!r.inserted) throw new Error("没存进去");
  const done = await processSourceRecord(db, r.record.id);
  expect(done.ok).toBe(true);
  return r.record.id;
}
const ship = (no: string, total: number, o: { qty?: number; track?: string } = {}) => `您的包裹已发货\n订单编号 ${no}\n* DEMO 杯子\n数量: ${o.qty ?? 1} ${total} JPY\n${o.track ? `运单号: ${o.track}\n` : ""}总价 ${total} JPY\n`;
const amountOf = async (id: string) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  return o!.amount == null ? null : `${Number(o!.amount)} ${o!.currency}`;
};
const hints = async () => ((await call(db, "GET", "/api/stock/unpriced")).json as UnpricedOrders).orders.map((o) => o.mailed.map((m) => `${m.amount} ${m.currency} ${m.what}`));
const filledLogs = () => db.select().from(auditLogs).where(eq(auditLogs.action, "order.mail_amount"));

describe("补旧单", () => {
  it("信的正文在事务外就读好了：写的时候不再读，别的查询不用等", async () => {
    const id = await order();
    // 这封有记号，不在补读的名单里，但补金额时要用到
    const mail = await old({ body: ship(A, 1200) });
    await db.update(sourceRecords).set({ processResult: { action: "order_updated", amountFor: [orderNoKey(A)] } }).where(eq(sourceRecords.id, mail));
    const inside: string[] = [];
    const real = client.transaction.bind(client);
    client.transaction = ((run: Parameters<typeof real>[0]) =>
      real((tx) => {
        const query = tx.query.bind(tx);
        tx.query = ((text: string, ...rest: []) => (inside.push(text), query(text, ...rest))) as typeof tx.query;
        return run(tx);
      })) as typeof client.transaction;
    expect(await backfillMailAmounts(db)).toEqual({ read: 0, filled: 1 });
    expect(await amountOf(id)).toBe("1200 JPY");
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.filter((q) => /^select /i.test(q) && q.split(" from ")[0]!.includes("raw_text"))).toEqual([]);
  });

  it("发货信里的总价补上；写操作记录；第二次不再读；用户清空后不再补", async () => {
    const id = await order();
    const mailId = await old({ body: ship(A, 1234), orderId: id });
    expect(await backfillMailAmounts(db)).toEqual({ read: 1, filled: 1 });
    expect(await amountOf(id)).toBe("1234 JPY");
    expect(await filledLogs()).toMatchObject([{ actor: "mail_job", objectId: id, diff: { amount: "1234", currency: "JPY", sourceRecordId: mailId } }]);
    const [row] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, mailId));
    expect(row!.processResult).toMatchObject({ action: "order_updated", orderId: id, amountFor: ["25000000010000001"] });
    await patchOrderFields(db, id, { amount: null });
    expect(await backfillMailAmounts(db)).toEqual({ read: 0, filled: 0 });
    expect(await amountOf(id)).toBeNull();
  });

  it("已有的不盖；手动锁定、取消、点过「不用改」的不补", async () => {
    const has = await order({ amount: "999", currency: "JPY" });
    await old({ body: ship(A, 1234), orderId: has });
    const kept = await order({ no: B });
    await old({ body: ship(B, 500), orderId: kept });
    expect((await call(db, "POST", "/api/stock/mail-check", { keep: [kept] })).json.ok).toBe(true);
    const gone = await order({ no: "250-0000003-0000003", status: "已取消" });
    await old({ body: ship("250-0000003-0000003", 500), orderId: gone });
    const locked = await order({ no: "250-0000004-0000004" });
    await patchOrderFields(db, locked, { amount: null });
    await old({ body: ship("250-0000004-0000004", 500), orderId: locked });
    expect(await backfillMailAmounts(db)).toEqual({ read: 4, filled: 0 });
    expect(await amountOf(has)).toBe("999 JPY");
    for (const id of [kept, gone, locked]) expect(await amountOf(id)).toBeNull();
    // 点过「不用改」的连线索也不给；锁定的还能点
    expect((await hints()).filter((h) => h.length)).toEqual([["500 JPY 合计"]]);
  });

  it("确认信优先：有确认信就不看发货信；确认信用了礼品卡，发货信的合计也不能当真", async () => {
    const a = await order({ qty: 3, boxes: 2 });
    await old({ body: ship(A, 1000), orderId: a });
    await old({ subject: "已订购：“DEMO 杯子”", from: "auto-confirm@amazon.co.jp", body: `订单编号 ${A}\n总价 3300 JPY`, orderId: a });
    const b = await order({ no: B });
    await old({ body: ship(B, 800), orderId: b });
    await old({ subject: "已订购：“DEMO 杯子”", from: "auto-confirm@amazon.co.jp", body: `订单编号 ${B}\n礼品卡金额: -200 JPY\n总价 800 JPY`, orderId: b });
    expect((await backfillMailAmounts(db)).filled).toBe(1);
    expect(await amountOf(a)).toBe("3300 JPY");
    expect(await amountOf(b)).toBeNull();
    expect(await hints()).toEqual([["1000 JPY 合计加回礼品卡", "800 JPY 合计，已减掉礼品卡"]]);
  });

  it("几封发货信各写一部分：不补，给加起来的数；件数不够、有两个包裹的也不补", async () => {
    const parts = await order({ qty: 2 });
    await old({ body: ship(A, 1000, { track: "DEMO11112222" }), orderId: parts });
    await old({ body: ship(A, 700, { track: "DEMO33334444" }), orderId: parts });
    const short = await order({ no: B, qty: 3 });
    await old({ body: ship(B, 900, { qty: 1 }), orderId: short });
    const twoBoxes = await order({ no: "250-0000003-0000003", boxes: 2 });
    await old({ body: ship("250-0000003-0000003", 400), orderId: twoBoxes });
    expect(await backfillMailAmounts(db)).toEqual({ read: 4, filled: 0 });
    const all = (await hints()).flat().sort();
    expect(all).toEqual(["1700 JPY 2 封发货信加起来", "400 JPY 发货信里的合计，可能只是一部分", "900 JPY 发货信里的合计，可能只是一部分"]);
  });

  it("同一封发货信重发一遍还是一单的钱；分不清是不是同一个包裹的几个数不加", async () => {
    const same = await order();
    await old({ body: ship(A, 1000), orderId: same });
    await old({ body: ship(A, 1000), orderId: same });
    const unclear = await order({ no: B, qty: 2 });
    await old({ body: ship(B, 1000), orderId: unclear });
    await old({ body: ship(B, 700), orderId: unclear });
    expect((await backfillMailAmounts(db)).filled).toBe(1);
    expect(await amountOf(same)).toBe("1000 JPY");
    expect(await hints()).toEqual([[]]);
  });

  it("退款信不补；币种和站点对不上只给线索；几封确认信不一样也只给线索", async () => {
    const refund = await order({ platform: "Amazon.de" });
    await old({ subject: "Your return", from: "return@amazon.de", body: `Order # ${A}\nGrand subtotal €40.00\nImport fees deposit: €5.90\nTotal estimated refund: €45.90`, orderId: refund });
    const odd = await order({ no: B, platform: "Amazon.de" });
    await old({ subject: "Ihre Bestellung bei Amazon.de", from: "auto-confirm@amazon.de", body: `Bestellnummer ${B}\nGesamtbetrag: USD 50.00`, orderId: odd });
    const twice = await order({ no: "250-0000003-0000003", platform: "Amazon.de" });
    for (const t of ["40,00", "45,90"]) await old({ subject: "Ihre Bestellung bei Amazon.de", from: "auto-confirm@amazon.de", body: `Bestellnummer 250-0000003-0000003\nGesamtbetrag: ${t} €`, orderId: twice });
    expect((await backfillMailAmounts(db)).filled).toBe(0);
    expect((await hints()).flat().sort()).toEqual(["40 EUR 几封确认信写的不一样", "45.9 EUR 几封确认信写的不一样", "50 USD 合计"]);
  });

  it("英文确认信：小计 + 进口费押金 + 合计，按合计补", async () => {
    const id = await order({ platform: "Amazon.de" });
    await old({ subject: "Your Amazon.de order of DEMO cup", from: "auto-confirm@amazon.de", body: `Order # ${A}\nGrand subtotal €40.00\nImport fees deposit: €5.90\nTotal estimated: €45.90`, orderId: id });
    expect((await backfillMailAmounts(db)).filled).toBe(1);
    expect(await amountOf(id)).toBe("45.9 EUR");
  });

  it("一封信几个订单各补各的；订单后来才建也对得上；手动录的单号带前缀也认", async () => {
    await old({ subject: "已订购：“DEMO 杯子”等", from: "auto-confirm@amazon.co.jp", body: `订单编号 ${A}\n总价 1000 JPY\n订单编号 ${B}\n总价 2500 JPY\n` });
    const a = await order({ no: `订单编号：${A}` });
    expect(await backfillMailAmounts(db)).toEqual({ read: 1, filled: 1 });
    const b = await order({ no: B });
    expect(await backfillMailAmounts(db)).toEqual({ read: 0, filled: 1 });
    expect([await amountOf(a), await amountOf(b)]).toEqual(["1000 JPY", "2500 JPY"]);
  });

  it("同一个单号有两单：不知道是哪单的，只给线索", async () => {
    await order();
    await order({ no: `Order # ${A}` });
    await old({ body: ship(A, 1234) });
    expect((await backfillMailAmounts(db)).filled).toBe(0);
    expect(await hints()).toEqual([["1234 JPY 合计；看板里有两单是这个单号"], ["1234 JPY 合计；看板里有两单是这个单号"]]);
  });

  it("快递公司、转运商的信里的钱是税费运费，不当货款", async () => {
    const id = await order();
    await old({ subject: "Customs charges due", from: "noreply@dhl.example", body: "Shipment 1234567890\nTotal: EUR 12.30", orderId: id });
    await old({ subject: "集运付款提示", from: "notify@buyandship.example", body: `订单 ${A}\n合计 JPY 850`, orderId: id });
    expect((await backfillMailAmounts(db)).filled).toBe(0);
    expect(await hints()).toEqual([[]]);
  });

  it("别的店：只写「¥」看不出是哪国的钱，不自动补；写明币种的补", async () => {
    const vague = await order({ no: "900000012345678", platform: "DEMO 店", currency: "CNY" });
    await old({ subject: "Order Confirmation", from: "shop@demo.example", body: "订单号: 900000012345678\n合计: ¥99", orderId: vague });
    const clear = await order({ no: "900000012345679", platform: "DEMO 店" });
    await old({ subject: "Order Confirmation", from: "shop@demo.example", body: "订单号: 900000012345679\n合计: CNY 88", orderId: clear });
    expect((await backfillMailAmounts(db)).filled).toBe(1);
    expect(await amountOf(clear)).toBe("88 CNY");
    expect(await hints()).toEqual([["99 CNY 合计"]]);
  });

  it("成本按下单那天的汇率重算，占用资金跟着变", async () => {
    const fetchedAt = new Date();
    await db.insert(fxRates).values([{ day: "2026-12-01", source: "history", fetchedAt, rates: { USD: "1", CNY: "7", JPY: "140" } }, { day: "2026-12-02", source: "history", fetchedAt, rates: { USD: "1", CNY: "7", JPY: "70" } }]);
    invalidateFxIndex();
    const id = await order();
    expect((await call(db, "GET", "/api/board/today")).json as BoardToday).toMatchObject({ uncosted: 1 });
    await old({ body: ship(A, 1000), orderId: id });
    await backfillMailAmounts(db);
    expect((await call(db, "GET", "/api/board/today")).json as BoardToday).toMatchObject({ uncosted: 0, capital: { total: "50.00" } });
    expect(((await call(db, "GET", "/api/stock")).json as StockPage).units).toMatchObject([{ cost: { total: "50.00" } }]);
  });
});

describe("新来的信", () => {
  it("先到的发货信只写了一部分，不当整单；确认信后到，按确认信补", async () => {
    const id = await order({ qty: 3 });
    await fresh({ body: ship(A, 1000, { track: "DEMO11112222" }) });
    expect(await amountOf(id)).toBeNull();
    await fresh({ subject: "已订购：“DEMO 杯子”", from: "auto-confirm@amazon.co.jp", body: `订单编号 ${A}\n总价 3300 JPY` });
    expect(await amountOf(id)).toBe("3300 JPY");
    await fresh({ body: ship(A, 1300, { track: "DEMO33334444" }) });
    expect(await amountOf(id)).toBe("3300 JPY");
    expect(await backfillMailAmounts(db)).toEqual({ read: 0, filled: 0 });
  });

  it("发货信写的就是整单：当场补上，留操作记录；点过「不用改」的不补", async () => {
    const id = await order();
    await fresh({ body: ship(A, 1000) });
    expect(await amountOf(id)).toBe("1000 JPY");
    expect(await filledLogs()).toHaveLength(1);
    const kept = await order({ no: B });
    await db.insert(auditLogs).values({ actor: "user", action: "order.mail_keep", objectType: "order", objectId: kept, summary: "不用改" });
    await fresh({ subject: "已订购：“DEMO 杯子”", from: "auto-confirm@amazon.co.jp", body: `订单编号 ${B}\n总价 3300 JPY` });
    expect(await amountOf(kept)).toBeNull();
  });

  it("一封确认信说了几单：别的单空着的也补上", async () => {
    const [a, b] = [await order(), await order({ no: B })];
    await fresh({ subject: "已订购：“DEMO 杯子”等", from: "auto-confirm@amazon.co.jp", body: `订单编号 ${A}\n总价 1000 JPY\n订单编号 ${B}\n总价 2500 JPY\n` });
    expect([await amountOf(a), await amountOf(b)]).toEqual(["1000 JPY", "2500 JPY"]);
  });

  it("退款信不改已有的金额，也不给空的补", async () => {
    const id = await order({ amount: "3300", currency: "JPY" });
    await fresh({ subject: `您的退款：订单编号 ${A} 已发货`, body: `订单编号 ${A}\n退款总额 3300 JPY\n总价 100 JPY` });
    expect(await amountOf(id)).toBe("3300 JPY");
    await db.execute(sql`UPDATE orders SET amount = NULL`);
    await fresh({ subject: `您的退款：订单编号 ${A} 已发货了`, body: `订单编号 ${A}\n退款总额 3300 JPY\n总价 100 JPY` });
    expect(await amountOf(id)).toBeNull();
  });
});

describe("帮手", () => {
  it("看不到线索里的金额", async () => {
    await order();
    await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
      expect((await call(db, "GET", "/api/stock/unpriced")).status).toBe(403);
      expect((await call(db, "GET", "/api/stock/mail-check")).status).toBe(403);
    });
  });
});
