/**
 * 退货、退款、换货的信收进来：看板里没有这一单的不新建，留在核实队列；有的只挂上去，商品、包裹、阶段都不动。
 * 正常的下单、发货信，顺口提到退货政策的照样建单。单号、商品、信全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { backfillMailAmounts } from "../../server/services/mailIngest/amounts.ts";
import { mailsOfOrders } from "../../server/services/mailIngest/mailRefs.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { settleReviews } from "../../server/services/mailIngest/reviewSweep.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { completePackage, createOrder } from "../../server/services/orders.ts";
import { enrichOrderProductFromMail } from "../../server/services/productFromMail.ts";
import { confirmTrackingMissingKeyReviews, listReviewItems, resolveReviewItem } from "../../server/services/reviewItems.ts";
import { reviewReasonText } from "../../src/lib/reviewApi.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  vi.stubEnv("FX_REFRESH", "0");
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, consolidations, cost_entries, stock_units, review_items, tasks CASCADE"));

const [US, JP, DE] = ["112-9600001-1000001", "250-9600001-1000001", "302-9600001-1000001"] as const;
type Mail = { from: string; subject: string; body: string };
const us = (subject: string, body: string): Mail => ({ from: "order-update@amazon.com", subject, body: `Amazon.com\nOrder #${US}\n${body}` });
const jp = (subject: string, body: string): Mail => ({ from: "order-update@amazon.co.jp", subject, body: `Amazon.co.jp\n注文番号 ${JP}\n${body}` });
const zh = (subject: string, body: string): Mail => ({ from: "order-update@amazon.co.jp", subject, body: `Amazon.co.jp\n订单编号 ${JP}\n${body}` });
const de = (subject: string, body: string): Mail => ({ from: "order-update@amazon.de", subject, body: `Amazon.de\nBestellnummer: ${DE}\n${body}` });

async function receive(m: Mail) {
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `ret${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 20, 0, n)), subject: m.subject, sender: m.from, rawText: m.body });
  const done = await processSourceRecord(db, r.record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return { id: r.record.id, action: "action" in done ? done.action : null };
}
const waiting = () => listReviewItems(db, { status: "open" });
const board = async () => ({
  orders: (await db.select().from(orders).orderBy(orders.orderNo)).map((o) => [o.orderNo, o.status, o.amount, o.notes]),
  items: (await db.select().from(orderItems).orderBy(orderItems.name)).map((i) => [i.name, i.quantity, i.unitPrice, i.cancelled]),
  packages: (await db.select().from(packages).orderBy(packages.trackingNo)).map((p) => [p.trackingNo, p.stage]),
});
const orderCount = async () => (await db.select().from(orders)).length;
/** 同一个订单号记了两张单 */
async function twice() {
  await createOrder(db, { platform: "Amazon.com", orderNo: US, items: [{ name: "DEMO Cup", quantity: 1 }], actor: "user" });
  await db.insert(orders).values({ platform: "Amazon.com", orderNo: `订单编号 ${US}`, mergeKey: `Amazon.com｜订单编号 ${US}`, status: "待发货" });
}

const REFUND = "Once we receive the item(s) below, we'll issue your refund.\n";
const LETTERS: [string, Mail][] = [
  ["英文退货", us("Your return of DEMO Cup", `${REFUND}DEMO Cup\nQuantity: 1\n`)],
  ["英文退款", us("Your refund for “DEMO Cup”", "Your refund has been issued.\nRefund total: $24.90\n")],
  ["英文换货", us("Your replacement order", "We're sending a replacement for the item below.\n")],
  ["日文退货", jp("返品リクエストを受け付けました", "以下の商品を受け取り次第、返金いたします。\n")],
  ["日文退款", jp("返金のお知らせ", "返金額: ￥1,980\n商品の返金が完了しました。\n")],
  ["日文换货", jp("交換商品を発送しました", "以下の商品をお送りします。\n追跡番号: 960000000001\n")],
  ["中文退货", zh("您的退货已收到", "收到以下商品后，我们会为您退款。\n")],
  ["中文退款", zh("您的退款已发放", "退款金额：1,980 日元\n")],
  ["中文换货", zh("换货商品已发货", "以下商品已寄出。\n运单号: JD9600000001\n")],
  ["德文退货", de("Ihre Rücksendung wurde bestätigt", "Sobald wir die unten aufgeführten Artikel erhalten, erstatten wir Ihnen den Betrag.\n")],
  ["德文退款", de("Ihre Erstattung für „DEMO Becher“", "Erstattung: 24,90 €\n")],
  ["德文换货", de("Ihre Ersatzlieferung wurde versandt", "Wir haben Ihnen einen Ersatzartikel geschickt.\n")],
];

describe("看板里没有这一单", () => {
  it.each(LETTERS)("%s的信：不新建，留在核实队列，人能找到", async (_name, letter) => {
    const { id, action } = await receive(letter);
    expect([action, await orderCount()]).toEqual(["review_enqueued", 0]);
    const [item, ...more] = await waiting();
    expect(more).toEqual([]);
    expect(item).toMatchObject({ reason: "return_no_order", sourceRecordId: id, deadEnd: false, sourceMail: { subject: letter.subject } });
    expect(reviewReasonText(item as never)).toBe("退货、退款的信，没对上单子");
    // 信还在，没有当成没用的收走
    const [row] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, id));
    expect([row!.processStatus, row!.rawText]).toEqual(["processed", letter.body]);
  });

  it.each(LETTERS)("%s的信：人还是能新建，商品名不是半句话", async (_name, letter) => {
    await receive(letter);
    const [item] = await waiting();
    expect(await resolveReviewItem(db, item!.id, { action: "confirm_create", actor: "user" })).toMatchObject({ ok: true });
    const { items, orders: made } = await board();
    expect([made.length, await waiting()]).toEqual([1, []]);
    expect(JSON.stringify(items)).not.toMatch(/below|refund|replacement|以下|返金|退款|寄出|Artikel/);
  });

  it("点「收起」就收起，什么都不建", async () => {
    await receive(LETTERS[0]![1]);
    const [item] = await waiting();
    await resolveReviewItem(db, item!.id, { action: "ignore", actor: "user" });
    expect([(await waiting()).length, await orderCount()]).toEqual([0, 0]);
  });

  it("只写了退货单号、没写订单号的：「全部建单」不会拿它建一单", async () => {
    await receive({ from: "return@amazon.com", subject: "Your return is on its way back", body: `Amazon.com\nReturn tracking number: 1Z9600000000000001\n${REFUND}` });
    expect((await waiting()).map((i) => i.reason)).not.toContain("missing_keys");
    await confirmTrackingMissingKeyReviews(db, { actor: "user" });
    expect(await orderCount()).toBe(0);
  });
});

describe("后来看板里有了这一单", () => {
  const letter = LETTERS[1]![1];
  const linked = async () => {
    const [o] = await db.select().from(orders);
    return (await mailsOfOrders(db, [o!.id])).get(o!.id)!.filter((m) => m.subject === letter.subject && !m.named).length;
  };

  it("确认信后到的：退款信自动归到这一单，单子不动", async () => {
    await receive(letter);
    await receive(us("Ordered: “DEMO Cup”", "Your order is confirmed.\n* DEMO Cup\nQuantity: 1\n$24.90\n\nGrand Total: $24.90\n"));
    const before = await board();
    expect(before.orders).toEqual([[US, "待发货", "24.9000", expect.anything()]]);
    expect(await settleReviews(db)).toBe(1);
    expect([(await waiting()).length, await linked(), await board()]).toEqual([0, 1, before]);
    // 再收拾一遍，没有别的变化
    expect([await settleReviews(db), await board()]).toEqual([0, before]);
  });

  it("人手动录的也一样；还没有的照旧留着", async () => {
    await receive(letter);
    expect([await settleReviews(db), (await waiting()).length]).toEqual([0, 1]);
    await createOrder(db, { platform: "Amazon.com", orderNo: US, items: [{ name: "DEMO Cup", quantity: 1 }], actor: "user" });
    const before = await board();
    expect([await settleReviews(db), (await waiting()).length, await linked(), await board()]).toEqual([1, 0, 1, before]);
  });

  it("同一个号有两张单的，不替人选", async () => {
    await receive(letter);
    await twice();
    expect([await settleReviews(db), (await waiting()).length]).toEqual([0, 1]);
    expect((await waiting())[0]!.choices).toHaveLength(2);
  });
});

describe("看板里已经有这一单", () => {
  const LIST = "* DEMO Cup\nQuantity: 1\n$19.00\n\n";
  const TRACK = { 英: "Return tracking number: 1Z9600000000000001\n", 日: "追跡番号: 960000000002\n", 中: "退货运单号: JD9600000099\n", 德: "Sendungsnummer: 00340000000000000017\n" };
  const own = async (o: { amount?: string; stage?: "in_transit" | "pending_ship"; done?: boolean } = {}) => {
    const no = { us: US, jp: JP, de: DE };
    const made = [];
    for (const [k, platform] of [["us", "Amazon.com"], ["jp", "Amazon.co.jp"], ["de", "Amazon.de"]] as const) {
      const r = await createOrder(db, { platform, orderNo: no[k], items: [{ name: `DEMO 原来的商品 ${k}`, quantity: 1 }], package: { trackingNo: `JD960000001${made.length}`, stage: o.stage ?? "in_transit" }, amount: o.amount, currency: o.amount ? "USD" : undefined, actor: "mail_job" });
      if (o.done) await completePackage(db, r.package!.id);
      made.push(r.order!.id);
    }
    return made;
  };
  /** 说换的那件已经寄出来了 */
  const sent = new Set(["日文换货", "中文换货", "德文换货"]);
  const quiet = LETTERS.filter(([name]) => !sent.has(name));

  it.each(quiet)("%s的信，单子已经到手：挂上去，商品、金额、包裹、状态都不变", async (name, letter) => {
    await own({ amount: "24.90", done: true });
    const before = await board();
    const track = TRACK[name[0] as keyof typeof TRACK];
    const { id, action } = await receive({ ...letter, body: `${letter.body}${LIST}${track}` });
    expect([action, (await waiting()).length, await board()]).toEqual(["order_updated", 0, before]);
    const [row] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, id));
    const [o] = await db.select().from(orders).where(eq(orders.id, (row!.processResult as { orderId: string }).orderId));
    expect(letter.body).toContain(o!.orderNo!);
  });

  it.each(quiet)("%s的信，单子还没发货、没填金额：退款金额不当实付，也不会变成运输中", async (_name, letter) => {
    await own({ stage: "pending_ship" });
    const before = await board();
    await receive({ ...letter, body: `${letter.body}${LIST}Refund total: $19.00\nReturn by January 31, 2027\n` });
    expect(await board()).toEqual(before);
    expect((await db.select().from(orders)).map((o) => o.expectedDeliveryDate)).toEqual([null, null, null]);
  });

  it.each<[string, Mail, string]>([
    ["英文", us("Your replacement has shipped", "We're sending a replacement for the item below.\nTracking number: 1Z9600000000000001\n"), "1Z9600000000000001"],
    ["日文", jp("交換商品を発送しました", "以下の商品をお送りします。\n追跡番号: 960000000001\n"), "960000000001"],
    ["中文", zh("换货商品已发货", "以下商品已寄出。\n运单号: JD9600000001\n"), "JD9600000001"],
    ["德文", de("Ihre Ersatzlieferung wurde versandt", "Wir haben Ihnen einen Ersatzartikel geschickt.\nSendungsnummer: 00340000000000000017\n"), "00340000000000000017"],
  ])("%s：换货寄来的新包裹还要到手，单号照旧挂上去", async (_name, letter, track) => {
    await own({ done: true });
    const before = await board();
    await receive(letter);
    const after = await board();
    expect(after.packages.filter(([no]) => no === track)).toEqual([[track, "in_transit"]]);
    expect([after.packages.length, after.items]).toEqual([before.packages.length + 1, before.items]);
  });

  it("同一个号有两张单：写了商品名、认得出是哪张的归过去；认不出的进核实队列让人点。两张都不动", async () => {
    await twice();
    const before = await board();
    await receive(LETTERS[1]![1]);
    expect([await waiting(), await board()]).toEqual([[], before]);
    await receive(LETTERS[0]![1]);
    expect([(await waiting()).map((i) => i.reason), await board()]).toEqual([["same_order_unclear"], before]);
  });

  it("以后打开这一单、再来别的信，也不会拿退货信里的名字改商品", async () => {
    const [id] = await own();
    await receive(us("Your return of DEMO Cup", `Item: DEMO Cup with a much longer name than before\n${REFUND}${LIST}`));
    const before = await board();
    expect(await enrichOrderProductFromMail(db, id!)).toMatchObject({ updated: false });
    expect(await board()).toEqual(before);
    expect(before.items.map(([name]) => name)).toContain("DEMO 原来的商品 us");
  });
});

describe("正常的下单、发货信：顺口提到退货的照样建单", () => {
  const POLICY = {
    en: "You can return items within 30 days of receipt. Once we receive the item, we'll issue your refund.\nReturn or replace items in Your Orders.\n",
    ja: "商品の到着後30日以内であれば返品できます。以下の商品を受け取り次第、返金いたします。\n",
    zh: "商品签收后 30 天内可以退货，收到商品后我们会为您退款。\n",
    de: "Sie können Artikel innerhalb von 30 Tagen zurückgeben. Sobald wir die Artikel erhalten, erstatten wir Ihnen den Betrag.\n",
  };
  const line = (name: string, qty: string, price: string) => `* ${name}\n${qty}: 1\n${price}\n\n`;
  const NO1 = { en: "1Z9600000000000001", ja: "960000000001", zh: "JD9600000001", de: "00340000000000000017" };
  const [en, ja, cn, ger] = [line("DEMO Cup", "Quantity", "$24.90"), line("DEMO カップ", "数量", "1,980 JPY"), line("DEMO 保温杯", "数量", "1,980 JPY"), line("DEMO Becher", "Menge", "24,90 €")];
  it.each<[string, Mail, string, string]>([
    ["英文下单", us("Ordered: “DEMO Cup”", `Thanks for your order.\n${en}${POLICY.en}`), "DEMO Cup", "待发货"],
    ["英文发货", us("Shipped: “DEMO Cup”", `Your package has shipped.\nTracking number: ${NO1.en}\n${en}${POLICY.en}`), "DEMO Cup", "运输中"],
    ["英文发货，商品就叫 Replacement", us("Your Amazon.com order of Replacement Filter has shipped", `Tracking number: ${NO1.en}\n${line("Replacement Filter", "Quantity", "$9.90")}${POLICY.en}`), "Replacement Filter", "运输中"],
    ["英文下单，标题写着免费退货", us("Your Amazon.com order is confirmed | Free returns", `Thanks for your order.\n${en}`), "DEMO Cup", "待发货"],
    ["日文下单", jp("ご注文の確認（返品・交換について）", `ご注文ありがとうございます。\n${ja}${POLICY.ja}`), "DEMO カップ", "待发货"],
    ["日文发货", jp("発送済み：「DEMO カップ」", `発送しました。\n追跡番号: ${NO1.ja}\n${ja}${POLICY.ja}`), "DEMO カップ", "运输中"],
    ["日文发货，商品是交换用的", jp("ご注文の発送：交換用フィルター", `発送しました。\n追跡番号: ${NO1.ja}\n${line("交換用フィルター", "数量", "980 JPY")}${POLICY.ja}`), "交換用フィルター", "运输中"],
    ["中文下单", zh("订单确认（7天无理由退货）", `已订购。\n${cn}${POLICY.zh}`), "DEMO 保温杯", "待发货"],
    ["中文发货", zh("已发货：“DEMO 保温杯”", `您的包裹已发货。\n运单号: ${NO1.zh}\n${cn}${POLICY.zh}`), "DEMO 保温杯", "运输中"],
    ["德文下单", de("Bestellt: „DEMO Becher“", `Vielen Dank für Ihre Bestellung.\n${ger}${POLICY.de}`), "DEMO Becher", "待发货"],
    ["德文发货", de("Ihre Amazon.de Bestellung wurde versandt – kostenlose Rücksendung", `Ihr Paket ist unterwegs.\nSendungsnummer: ${NO1.de}\n${ger}${POLICY.de}`), "DEMO Becher", "运输中"],
    ["德文发货，商品是配件", de("Versandt: Ersatzfilter DEMO", `Ihr Paket ist unterwegs.\nSendungsnummer: ${NO1.de}\n${line("Ersatzfilter DEMO", "Menge", "9,90 €")}${POLICY.de}`), "Ersatzfilter DEMO", "运输中"],
  ])("%s", async (_name, letter, name, status) => {
    const { action } = await receive(letter);
    expect([action, (await waiting()).length]).toEqual(["order_created", 0]);
    expect((await db.select().from(orders)).map((o) => [o.status, o.notes])).toEqual([[status, name]]);
    expect((await db.select().from(orderItems)).map((i) => [i.name, i.quantity])).toEqual([[name, 1]]);
    expect((await board()).packages.map(([, stage]) => stage)).toEqual(status === "运输中" ? ["in_transit"] : []);
  });

  it("标题写着免费退货的确认信，实付照样填上；后来的退款信不动它", async () => {
    await receive(us("Order confirmed | Free returns", `Thanks for your order.\n${en}Order Total: $30.00\n`));
    await receive(jp("ご注文の確認（返品・交換について）", `ご注文ありがとうございます。\n${ja}合計: ¥1,980\n`));
    const paid = async () => (await db.select().from(orders).orderBy(orders.orderNo)).map((o) => [o.orderNo, o.amount && Number(o.amount), o.currency]);
    expect(await paid()).toEqual([[US, 30, "USD"], [JP, 1980, "JPY"]]);
    await receive(us("Your refund for order", `Once we receive the item, we'll issue your refund.\nOrder Total: $24.90\n`));
    expect(await paid()).toEqual([[US, 30, "USD"], [JP, 1980, "JPY"]]);
  });

  it("以前收过、当时没读到金额的确认信：升级后第一次打开就补上，已有的金额不动", async () => {
    await receive(us("Order confirmed | Free returns", `Thanks for your order.\n${en}Order Total: $30.00\n`));
    await receive(jp("ご注文の確認（返品・交換について）", `ご注文ありがとうございます。\n${ja}合計: ¥1,980\n`));
    // 旧版本留下的样子：信处理过、记着「没写钱」，美亚那单的金额空着，日亚那单人已经填过
    await db.execute(sql`UPDATE source_records SET process_result = process_result || '{"amountFor": []}'::jsonb`);
    await db.update(orders).set({ amount: null }).where(eq(orders.orderNo, US));
    await db.update(orders).set({ amount: "2500" }).where(eq(orders.orderNo, JP));
    expect(await backfillMailAmounts(db)).toMatchObject({ filled: 1 });
    expect((await db.select().from(orders).orderBy(orders.orderNo)).map((o) => [o.orderNo, Number(o.amount), o.currency])).toEqual([[US, 30, "USD"], [JP, 2500, "JPY"]]);
  });

  it("还没填过金额的单，补发的确认信标题写着免费退货：照样补上", async () => {
    await createOrder(db, { platform: "Amazon.com", orderNo: US, items: [{ name: "DEMO Cup", quantity: 1 }], actor: "user" });
    await receive(us("Order confirmed | Free returns", `Thanks for your order.\n${en}Order Total: $30.00\n`));
    expect((await db.select().from(orders)).map((o) => [o.orderNo, o.amount && Number(o.amount), o.currency])).toEqual([[US, 30, "USD"]]);
  });
});
