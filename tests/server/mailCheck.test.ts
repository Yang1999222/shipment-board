/** v3.1 按邮件核对：旧版本记错的件数、少记的商品、没读到的金额，点了才改（全是编的数据）。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orderPackages, orders, packages, reviewItems, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { applyMailExtractUpdate, patchOrderFields } from "../../server/services/orders.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const NO = "250-0000001-0000001";
const mail = (items: [string, number, number][], total: number) => `订单编号\n${NO}\n\n${items.map(([n, q, p]) => `* ${n}\n  数量: ${q}\n  ${p} JPY\n`).join("\n")}\n总价\n${total} JPY\n`;
async function order(o: { by?: string; amount?: string; items: { name: string; quantity: number; unitPrice?: string | null }[]; mails: [string, string][] }) {
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NO, amount: o.amount, currency: o.amount ? "JPY" : null }).returning();
  await db.insert(orderItems).values(o.items.map((i) => ({ orderId: row!.id, ...i })));
  await db.insert(auditLogs).values({ actor: o.by ?? "mail_job", action: "order.create", objectType: "order", objectId: row!.id, summary: "建单" });
  let n = 0;
  // 时间错开：同一毫秒存进去的两封，谁先谁后不一定
  for (const [subject, rawText] of o.mails)
    await db.insert(sourceRecords).values({ source: "qq_mail", externalId: `m${n++}`, receivedAt: new Date(Date.now() - 3_600_000 + n * 1000), subject, sender: "auto-confirm@amazon.co.jp", rawText, classification: "order", dedupeKey: `m${n}`, processResult: { action: "order_created", orderId: row!.id } } as never);
  return row!.id;
}
const lines = (id: string) => db.select({ name: orderItems.name, q: orderItems.quantity, p: orderItems.unitPrice }).from(orderItems).where(eq(orderItems.orderId, id)).orderBy(orderItems.quantity);
const fixes = async () => (await call(db, "GET", "/api/stock/mail-check")).json.fixes as { orderId: string; lines: { from: number | null; to: number }[]; amount: unknown }[];

describe("按邮件核对", () => {
  it("件数记成 7、少记一件商品、没金额：列出来；点了才改，库存和成本跟着变", async () => {
    const id = await order({ items: [{ name: "DEMO 保温杯 480ml", quantity: 7 }], mails: [["已订购：“DEMO 保温杯”", mail([["DEMO 保温杯 480ml", 1, 3000], ["DEMO 旅行枕 充气款", 2, 1000]], 5500)]] });
    await ensureStock(db);
    expect(await db.select().from(stockUnits)).toHaveLength(7);
    const list = await fixes();
    expect(list).toMatchObject([{ orderId: id, lines: [{ from: 7, to: 1 }, { from: null, to: 2 }], amount: { amount: "5500", currency: "JPY" } }]);
    expect((await lines(id))[0]!.q).toBe(7);

    const r = await call(db, "POST", "/api/stock/mail-check", { apply: [id] });
    expect(r.json).toMatchObject({ ok: true, changed: 1 });
    expect((await lines(id)).map((l) => [l.name, l.q, Number(l.p)])).toEqual([["DEMO 保温杯 480ml", 1, 3000], ["DEMO 旅行枕 充气款", 2, 1000]]);
    expect(await db.select().from(stockUnits)).toHaveLength(3);
    expect((await db.select().from(orders))[0]).toMatchObject({ currency: "JPY" });
    expect(await fixes()).toEqual([]);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "order.mail_fix")))).toHaveLength(1);
  });

  it("同一样商品以前记成了两行：当一行列出来，点了两行一起改，库存只剩信里那几件，也不再提示", async () => {
    const name = "DEMO 保温杯 480ml";
    const id = await order({ amount: "3000", items: [{ name, quantity: 4 }, { name, quantity: 7 }], mails: [["已订购：“DEMO 保温杯”", mail([[name, 1, 3000]], 3000)], ["已发货", mail([[name, 1, 3000]], 3000)]] });
    await ensureStock(db);
    expect(await db.select().from(stockUnits)).toHaveLength(7);
    expect(await fixes()).toMatchObject([{ orderId: id, lines: [{ from: 7, to: 1 }], amount: null }]);
    expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
    expect((await lines(id)).map((l) => [l.q, Number(l.p)]).sort()).toEqual([[1, 0], [1, 3000]]);
    expect(await db.select().from(stockUnits)).toHaveLength(1);
    expect(await fixes()).toEqual([]);
  });

  it.each([["都没写价", [null, null]], ["一行写了价", ["3000", null]], ["都写了价", ["3000", "3000"]]] as const)("两行同名、各自分到了不同包裹，信里写的是一行 2 件（%s）：件数对得上，不提示；信里写 3 件才提示", async (_, prices) => {
    const name = "DEMO 保温杯 480ml";
    const id = await order({ amount: "6000", items: prices.map((unitPrice) => ({ name, quantity: 1, unitPrice })), mails: [["已订购：“DEMO 保温杯”", mail([[name, 2, 3000]], 6000)]] });
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, id));
    const boxes = await db.insert(packages).values(items.map((_x, i) => ({ carrier: "DEMO", trackingNo: `DEMO000000${i}`, stage: "in_transit" }))).returning();
    await db.insert(orderPackages).values(boxes.map((b) => ({ orderId: id, packageId: b.id })));
    // 还没分配、最多一行有价：是信里重复读出来的，只算 1 件
    expect(await fixes()).toMatchObject(prices[1] ? [] : [{ lines: [{ from: 1, to: 2 }] }]);
    const put = await call(db, "PUT", `/api/orders/${id}/allocations`, { allocations: items.map((i, k) => ({ orderItemId: i.id, packageId: boxes[k]!.id, quantity: 1 })) });
    expect(put.status, put.text).toBe(200);
    expect(await fixes()).toEqual([]);
    await ensureStock(db);
    expect(await db.select().from(stockUnits)).toHaveLength(2);

    await db.insert(sourceRecords).values({ ...(await db.select().from(sourceRecords))[0]!, id: undefined, externalId: "再来一封", dedupeKey: "再来一封", rawText: mail([[name, 3, 3000]], 9000) });
    expect(await fixes()).toMatchObject([{ lines: [{ from: 2, to: 3 }] }]);
    expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
    await ensureStock(db);
    expect(await db.select().from(stockUnits)).toHaveLength(3);
    expect(await fixes()).toEqual([]);
  });

  it("包裹已经签收、件数以前多记了：改完件数，状态从「部分签收」变成「已签收」；记成两行的也一样", async () => {
    const name = "DEMO 保温杯 480ml";
    for (const items of [[{ name, quantity: 7 }], [{ name, quantity: 4 }, { name, quantity: 7 }]]) {
      await client.exec("truncate orders, packages, source_records, audit_logs cascade");
      const id = await order({ amount: "3000", items, mails: [["已订购：“DEMO 保温杯”", mail([[name, 1, 3000]], 3000)]] });
      const [box] = await db.insert(packages).values({ carrier: "DEMO", trackingNo: "DEMO0000001", stage: "delivered" }).returning();
      await db.insert(orderPackages).values({ orderId: id, packageId: box!.id });
      expect(await refreshOrderStatus(db, id)).toBe("部分签收");
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
      expect((await db.select().from(orders))[0]!.status).toBe("已签收");
    }
  });

  it("标价写在已经有库存的那一行上，不管它排第几", async () => {
    const name = "DEMO 保温杯 480ml";
    const id = await order({ amount: "3000", items: [{ name, quantity: 2 }], mails: [["已订购：“DEMO 保温杯”", mail([[name, 1, 3000]], 3000)]] });
    await ensureStock(db);
    const [own] = await db.select().from(orderItems);
    // 编号比它小的一行，排在它前面
    await db.insert(orderItems).values({ id: "00000000-0000-4000-8000-000000000001", orderId: id, name, quantity: 5 });
    expect(await fixes()).toMatchObject([{ lines: [{ from: 5, to: 1 }] }]);
    await call(db, "POST", "/api/stock/mail-check", { apply: [id] });
    expect((await db.select().from(stockUnits)).map((u) => u.orderItemId)).toEqual([own!.id]);
    expect(await fixes()).toEqual([]);
  });

  it("自动建的单漏记了一样、金额也只有记下那样的：补商品时金额一起改；对不上数的不提金额", async () => {
    const letter: [string, string] = ["已订购：“DEMO 耳机”", mail([["DEMO 耳机", 1, 20000], ["DEMO 水壶", 1, 4000]], 24500)];
    const id = await order({ amount: "20000", items: [{ name: "DEMO 耳机", quantity: 1, unitPrice: "20000" }], mails: [letter] });
    expect(await fixes()).toMatchObject([{ orderId: id, lines: [{ from: null, to: 1 }], amount: { amount: "24500", currency: "JPY", from: "20000" } }]);
    expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
    expect(Number((await db.select().from(orders))[0]!.amount)).toBe(24500);
    expect(await fixes()).toEqual([]);
    // 金额不是记下那几样的合计：不知道是怎么来的，只补商品
    await db.update(orders).set({ amount: "19000" }).where(eq(orders.id, id));
    await db.delete(orderItems).where(eq(orderItems.name, "DEMO 水壶"));
    expect(await fixes()).toMatchObject([{ lines: [{ to: 1 }], amount: null }]);
  });

  it("手动录入的件数以人填的为准，只补空金额；填过的金额不动", async () => {
    const id = await order({ by: "user", items: [{ name: "DEMO 杯子 A", quantity: 2 }], mails: [["已订购", mail([["DEMO 杯子 A", 1, 900]], 990)]] });
    expect(await fixes()).toMatchObject([{ orderId: id, lines: [], amount: { amount: "990" } }]);
    await db.update(orders).set({ amount: "1000", currency: "JPY" });
    expect(await fixes()).toEqual([]);
  });

  describe("自动建的单只记了商品价", () => {
    // 商品 3000 + 2 × 500 = 4000，信里写的实付 4608
    const confirm = (total = 4608): [string, string] => ["已订购：“DEMO 保温杯”", mail([["DEMO 保温杯 480ml", 1, 3000], ["DEMO 旅行枕 充气款", 2, 500]], total)];
    const items = [{ name: "DEMO 保温杯 480ml", quantity: 1 }, { name: "DEMO 旅行枕 充气款", quantity: 2 }];
    const amountNow = async () => Number((await db.select().from(orders))[0]!.amount);

    it("列出原来的和信里的；点了才改，改完不再列", async () => {
      const id = await order({ amount: "4000", items, mails: [confirm()] });
      expect(await fixes()).toMatchObject([{ orderId: id, lines: [], amount: { from: "4000", amount: "4608", currency: "JPY" } }]);
      expect(await amountNow()).toBe(4000);
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
      expect(await amountNow()).toBe(4608);
      expect(await fixes()).toEqual([]);
      const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, "order.mail_fix"));
      expect(log!.diff).toMatchObject({ amount: { from: "4000", amount: "4608" } });
    });

    it.each<[string, Parameters<typeof order>[0]]>([
      ["手动录入的单", { by: "user", amount: "4000", items, mails: [confirm()] }],
      ["登记的不是商品价合计", { amount: "4100", items, mails: [confirm()] }],
      ["信里的合计更低（用了优惠）", { amount: "4000", items, mails: [confirm(3800)] }],
      ["信里的合计一样", { amount: "4000", items, mails: [confirm(4000)] }],
      ["两封确认信写的不一样", { amount: "4000", items, mails: [confirm(), confirm(4700)] }],
      ["只有发货信", { amount: "4000", items, mails: [["已发货", confirm()[1]]] }],
    ])("不列：%s", async (_, o) => {
      await order(o);
      expect(await fixes()).toEqual([]);
    });

    it("不列：人补填过、改过金额的，改完又解锁也不列", async () => {
      const id = await order({ amount: "4000", items, mails: [confirm()] });
      await db.insert(auditLogs).values({ actor: "user", action: "order.fill_cost", objectType: "order", objectId: id, summary: "补填", diff: {} });
      expect(await fixes()).toEqual([]);
      await db.delete(auditLogs).where(eq(auditLogs.action, "order.fill_cost"));
      expect(await fixes()).toHaveLength(1);
      expect((await patchOrderFields(db, id, { amount: "4000", currency: "JPY" })).ok).toBe(true);
      expect(await fixes()).toEqual([]);
      expect((await patchOrderFields(db, id, { unlock: ["amount", "currency"] })).ok).toBe(true);
      expect(await fixes()).toEqual([]);
      expect(await amountNow()).toBe(4000);
    });

    it("只改过别的字段的照常列", async () => {
      const id = await order({ amount: "4000", items, mails: [confirm()] });
      expect((await patchOrderFields(db, id, { notes: "DEMO 备注" })).ok).toBe(true);
      expect(await fixes()).toHaveLength(1);
    });

    it("列出来以后被人改了金额：不盖掉", async () => {
      const id = await order({ amount: "4000", items, mails: [confirm()] });
      expect(await fixes()).toHaveLength(1);
      await patchOrderFields(db, id, { amount: "4500", currency: "JPY" });
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).status).toBe(409);
      expect(await amountNow()).toBe(4500);
    });
  });

  describe("只有发货信，分几个包裹发", () => {
    const CUP = "DEMO 杯子 A";
    const sent = (track: string | null, quantity = 1, total = 990): [string, string] => ["已发货：“DEMO 杯子”", mail([[CUP, quantity, 900]], total) + (track ? `\n运单号\n${track}\n` : "")];
    const cup = (quantity: number, mails: [string, string][], amount?: string) => order({ amount, items: [{ name: CUP, quantity }], mails });

    it("两个单号各发 1 件：记 2 件不列；只记了 1 件的，提示改成 2 件", async () => {
      const id = await cup(2, [sent("DEMO10000001"), sent("DEMO10000002")], "1980");
      expect(await fixes()).toEqual([]);
      await db.update(orderItems).set({ quantity: 1 });
      expect(await fixes()).toMatchObject([{ orderId: id, lines: [{ from: 1, to: 2 }], amount: null }]);
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
      expect((await lines(id)).map((l) => l.q)).toEqual([2]);
      expect(await fixes()).toEqual([]);
    });
    it("同一个单号发了几封，记成 7 件的照样改回 1 件", async () => {
      await cup(7, [sent("DEMO10000001"), sent("DEMO10000001")], "990");
      expect(await fixes()).toMatchObject([{ lines: [{ from: 7, to: 1 }] }]);
    });
    it("退货信也列商品、也带单号：不当成又发了一件", async () => {
      await cup(1, [sent("DEMO10000001"), ["您的退货申请已收到", sent("DEMO10000009")[1]]], "990");
      expect(await fixes()).toEqual([]);
      await db.update(orderItems).set({ quantity: 7 });
      expect(await fixes()).toMatchObject([{ lines: [{ from: 7, to: 1 }] }]);
    });
    it("几封都没写单号：不建议改少；比信里还少的才提示", async () => {
      await cup(2, [sent(null), sent(null)], "1980");
      expect(await fixes()).toEqual([]);
      await db.update(orderItems).set({ quantity: 7 });
      expect(await fixes()).toEqual([]);
      await db.delete(sourceRecords);
      await db.delete(orders);
      await cup(1, [sent(null, 2), sent(null, 2)], "1980");
      expect(await fixes()).toMatchObject([{ lines: [{ from: 1, to: 2 }] }]);
    });
    it("件数和空着的金额一次改好；两个包裹一样贵时，不把一个包裹的当整单", async () => {
      const id = await cup(7, [sent("DEMO10000001")]);
      expect(await fixes()).toMatchObject([{ lines: [{ from: 7, to: 1 }], amount: { amount: "990", from: null } }]);
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json.changed).toBe(1);
      expect(Number((await db.select().from(orders))[0]!.amount)).toBe(990);
      expect(await fixes()).toEqual([]);
      await db.delete(sourceRecords);
      await db.delete(orders);
      await cup(2, [sent("DEMO10000001"), sent("DEMO10000002")]);
      expect(await fixes()).toEqual([]);
      const { orders: [o] } = (await call(db, "GET", "/api/stock/unpriced")).json as { orders: { mailed: unknown[] }[] };
      expect(o!.mailed).toEqual([{ amount: "1980", currency: "JPY", what: "2 封发货信加起来" }]);
    });
  });

  describe("同一个订单号有几张单", () => {
    const CUP = "DEMO 保温杯 480ml";
    const one = async (o: { no?: string; quantity?: number; by?: string; amount?: string } = {}) => {
      const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: o.no ?? NO, amount: o.amount, currency: o.amount ? "JPY" : null }).returning();
      await db.insert(orderItems).values({ orderId: row!.id, name: CUP, quantity: o.quantity ?? 1 });
      await db.insert(auditLogs).values({ actor: o.by ?? "mail_job", action: "order.create", objectType: "order", objectId: row!.id, summary: "建单", diff: { input: { amount: o.amount ?? null } } });
      return row!.id;
    };
    /** 真的走一遍收信 */
    const arrive = async (o: { from?: string; subject?: string; total?: number } = {}) => {
      const [row] = await db.insert(sourceRecords).values({ source: "qq_mail", externalId: "in1", dedupeKey: "in1", receivedAt: new Date(Date.UTC(2026, 11, 5)), sender: o.from ?? "auto-confirm@amazon.co.jp", subject: o.subject ?? `ご注文の確認 ${NO}`, rawText: `Amazon.co.jp\n注文番号: ${NO}\n\n* ${CUP}\n数量: 1\n1000 JPY\n\n合計: JPY ${o.total ?? 1000}`, classification: "order", processStatus: "pending" }).returning();
      return (await processSourceRecord(db, row!.id)) as { action?: string; reviewItemId?: string };
    };
    const merge = async (keepId: string, dropId: string) => expect((await call(db, "POST", "/api/orders/merge", { keepId, dropIds: [dropId] })).status).toBe(200);
    const changes = async () => (await fixes()).map((f) => f.lines.map((l) => [l.from, l.to]));

    it("两张都在时来的确认信：合并以后照样拿来核对，点一次就改好", async () => {
      const [kept, dropped] = [await one({ quantity: 7 }), await one({ no: `订单编号 ${NO}`, by: "user" })];
      expect((await arrive()).action).toBe("order_known");
      expect(await changes(), "还没合并，不知道说的是哪张").toEqual([]);
      await merge(kept, dropped);
      expect(await changes()).toEqual([[[7, 1]]]);
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [kept] })).json).toMatchObject({ ok: true, changed: 1 });
      expect((await lines(kept)).map((l) => l.q)).toEqual([1]);
      expect(await fixes()).toEqual([]);
    });

    it("说过不是重复的：整单的信不拿来改其中一张，信并进了哪张也一样", async () => {
      const [a, b] = [await one({ quantity: 7 }), await one({ no: `订单编号 ${NO}`, quantity: 3 })];
      await arrive();
      expect((await call(db, "POST", "/api/orders/duplicates/keep", { orderIds: [a, b] })).status).toBe(200);
      expect(await fixes()).toEqual([]);
      await db.update(sourceRecords).set({ processResult: { action: "order_created", orderId: a } });
      await db.insert(auditLogs).values({ actor: "user", action: "order.field_patch", objectType: "order", objectId: b, summary: "改备注", diff: {} });
      expect(await fixes()).toEqual([]);
      expect((await call(db, "POST", "/api/stock/mail-check", { apply: [a] })).status).toBe(409);
      expect((await lines(a)).map((l) => l.q)).toEqual([7]);
    });

    it("发件人不在名单里的、核实队列里点过「忽略」的信，不按订单号认", async () => {
      process.env.MAIL_TRUSTED_SENDERS = "amazon.co.jp";
      try {
        const id = await one({ quantity: 7 });
        // 改一下数据，让核对重新算，不用上次记住的
        const touch = () => db.insert(auditLogs).values({ actor: "user", action: "order.field_patch", objectType: "order", objectId: id, summary: "改备注", diff: {} });
        expect((await arrive({ from: "someone@example.com" })).action).toBe("review_enqueued");
        expect(await fixes()).toEqual([]);
        process.env.MAIL_TRUSTED_SENDERS = "example.com";
        await touch();
        expect(await changes(), "名单里加上了就认").toEqual([[[7, 1]]]);
        await db.update(reviewItems).set({ status: "ignored" });
        expect(await fixes()).toEqual([]);
      } finally {
        delete process.env.MAIL_TRUSTED_SENDERS;
      }
    });

    it("合并时从另一张带过来的金额：那张是人填的就不提示改，是邮件记的照常提示", async () => {
      const [kept, dropped] = [await one(), await one({ no: `订单编号 ${NO}`, by: "user", amount: "1000" })];
      await arrive({ total: 1100 });
      await merge(kept, dropped);
      expect((await db.select().from(orders).where(eq(orders.id, kept)))[0]).toMatchObject({ currency: "JPY" });
      expect(Number((await db.select().from(orders).where(eq(orders.id, kept)))[0]!.amount)).toBe(1000);
      expect(await fixes()).toEqual([]);
      await db.update(auditLogs).set({ actor: "mail_job" }).where(eq(auditLogs.objectId, dropped));
      expect(await fixes()).toMatchObject([{ orderId: kept, lines: [], amount: { from: "1000", amount: "1100" } }]);
    });
  });

  it("只有几封发货邮件、合计各不相同：不猜整单金额；点「不用改」后不再提示", async () => {
    const id = await order({ items: [{ name: "DEMO 杯子 A", quantity: 4 }], mails: [["已发货", mail([["DEMO 杯子 A", 1, 900]], 990)], ["已发货", mail([["DEMO 帽子 B 款", 1, 500]], 550)]] });
    expect(await fixes()).toMatchObject([{ lines: [{ from: 4, to: 1 }, { from: null, to: 1 }], amount: null }]);
    expect((await call(db, "POST", "/api/stock/mail-check", { keep: [id] })).json.ok).toBe(true);
    expect(await fixes()).toEqual([]);
  });

  it("后来的发货邮件：件数不同不多插一行，标价补上，整单金额不被一个包裹的合计盖掉", async () => {
    const id = await order({ amount: "5500", items: [{ name: "DEMO 保温杯 480ml", quantity: 2 }], mails: [] });
    const r = await applyMailExtractUpdate(db, id, { items: [{ name: "DEMO 保温杯 480ml", quantity: 1, unitPrice: 3000 }], amount: 3300, currency: "JPY", amountIfEmpty: true, actor: "mail_job" });
    expect(r.ok).toBe(true);
    expect((await lines(id)).map((l) => [l.q, Number(l.p)])).toEqual([[2, 3000]]);
    expect(Number((await db.select().from(orders))[0]!.amount)).toBe(5500);
  });
});
