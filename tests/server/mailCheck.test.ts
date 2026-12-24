/** v3.1 按邮件核对：旧版本记错的件数、少记的商品、没读到的金额，点了才改（全是编的数据）。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orders, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { applyMailExtractUpdate, patchOrderFields } from "../../server/services/orders.ts";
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
async function order(o: { by?: string; amount?: string; items: { name: string; quantity: number }[]; mails: [string, string][] }) {
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NO, amount: o.amount, currency: o.amount ? "JPY" : null }).returning();
  await db.insert(orderItems).values(o.items.map((i) => ({ orderId: row!.id, ...i })));
  await db.insert(auditLogs).values({ actor: o.by ?? "mail_job", action: "order.create", objectType: "order", objectId: row!.id, summary: "建单" });
  let n = 0;
  for (const [subject, rawText] of o.mails)
    await db.insert(sourceRecords).values({ source: "qq_mail", externalId: `m${n++}`, receivedAt: new Date(), subject, sender: "auto-confirm@amazon.co.jp", rawText, classification: "order", dedupeKey: `m${n}`, processResult: { action: "order_created", orderId: row!.id } } as never);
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
