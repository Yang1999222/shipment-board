/* eslint-disable @typescript-eslint/no-explicit-any */
/** 退款信里写着、还没记的钱（v3.13.1）：给提示，点了才记；记过的、不用记的不再提。单号、商品、金额全是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { RefundHint } from "../../shared/contracts/refundMail.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { deletedShipments, orders, sourceRecords } from "../../server/db/schema.ts";
import { runAs, type Identity } from "../../server/identity.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

let n = 0;
const make = async (items: { name: string; quantity: number }[] = [{ name: "DEMO 路由器", quantity: 1 }], more: Record<string, unknown> = {}) =>
  (await call(db, "POST", "/api/orders", { platform: "Amazon.co.jp", currency: "JPY", amount: "9000", orderNo: `250-960${String(++n).padStart(4, "0")}-1000001`, items, ...more })).json.order as any;
const done = (name: string, amount = "1,200", reason = "降低出口费用", qty = 1) => `您的订单，已为您￥${amount}成功办理退款。\n商品： ${name}     数量： ${qty}     原因： ${reason}     退款详情如下：`;
const coming = "Once we've received the item below, we'll issue your refund.\nTotal estimated refund*  €50.00";
async function mail(orderId: string | null, body: string, o: { subject?: string; day?: number; status?: string } = {}) {
  const [r] = await db.insert(sourceRecords).values({
    source: "qq_mail", externalId: `r${++n}`, dedupeKey: `r${n}`, receivedAt: new Date(Date.UTC(2026, 11, o.day ?? 5, 3, n % 60)), subject: o.subject ?? "关于订单退款 250-9600001-1000001", sender: "DEMO <no-reply@amazon.co.jp>",
    rawText: body, processStatus: (o.status ?? "processed") as any, processResult: { action: "order_updated", ...(orderId ? { orderId } : {}) },
  }).returning();
  return r!.id;
}
const units = async (o: any) => (await call(db, "GET", `/api/stock?status=all&order=${o.id}`)).json.units as any[];
const hints = async (o: any) => (await call(db, "GET", `/api/stock/refunds/${o.id}`)).json.mails as RefundHint[];
const all = async () => (await call(db, "GET", "/api/tidy/refund-mails")).json.items as RefundHint[];
const tidy = async () => ((await call(db, "GET", "/api/tidy")).json.items as any[]).find((i) => i.kind === "refund")?.total ?? 0;
const book = async (o: any, h: Pick<RefundHint, "amount" | "currency" | "unitIds" | "day">, back = false) => call(db, "POST", `/api/stock/refunds/${o.id}`, { amount: h.amount, currency: h.currency, paidDay: h.day, unitIds: h.unitIds, back });
const skip = (mailIds: string[], on = true) => call(db, "POST", "/api/tidy/refund-mails", { mailIds, skip: on });

describe("提示", () => {
  it("写明金额、原因、哪一件；没点之前成本不动，照着记了就减下来、不再提；删掉那笔又提", async () => {
    const o = await make([{ name: "DEMO 路由器", quantity: 1 }, { name: "DEMO 网线", quantity: 2 }]);
    const cost = async () => (await units(o)).reduce((sum, u) => sum + Number(u.cost.total), 0);
    const before = await cost();
    const id = await mail(o.id, done("DEMO 网线"));
    const list = await units(o);
    const [h, ...more] = await hints(o);
    expect(more).toEqual([]);
    expect(h).toMatchObject({ orderId: o.id, mailIds: [id], day: "2026-12-05", amount: "1200", currency: "JPY", done: true, reason: "降低出口费用", kept: true });
    expect(h!.unitIds).toHaveLength(1);
    expect(list.find((u) => u.id === h!.unitIds[0]).name).toBe("DEMO 网线");
    expect([await cost(), await tidy()]).toEqual([before, 1]);
    const r = await book(o, h!);
    expect(r.status).toBe(200);
    expect([await hints(o), await tidy()]).toEqual([[], 0]);
    await call(db, "POST", `/api/stock/refunds/${o.id}/remove`, { ids: r.json.ids });
    expect(await hints(o)).toEqual([h]);
    await skip(h!.mailIds);
  });

  it("只写了 ¥ 的，单子登记的是人民币就按人民币", async () => {
    const o = await make(undefined, { currency: "CNY", amount: "500" });
    const id = await mail(o.id, done("DEMO 路由器", "30"));
    expect((await hints(o))[0]).toMatchObject({ amount: "30", currency: "CNY" });
    await skip([id]);
  });

  it("同一笔来了两封，算一笔；两件各退一样多的，是两笔，记一笔去一笔", async () => {
    const o = await make([{ name: "DEMO 路由器", quantity: 1 }, { name: "DEMO 网线", quantity: 1 }]);
    const first = await mail(o.id, done("DEMO 路由器"), { day: 5 });
    const again = await mail(o.id, done("DEMO 路由器"), { day: 6 });
    expect((await hints(o)).map((h) => [h.day, h.mailIds])).toEqual([["2026-12-06", [again, first]]]);
    const other = await mail(o.id, done("DEMO 网线"), { day: 7 });
    const [b, a] = await hints(o);
    expect([b!.mailIds, a!.mailIds]).toEqual([[other], [again, first]]);
    await book(o, b!);
    expect((await hints(o)).map((h) => h.mailIds)).toEqual([[again, first]]);
    await book(o, a!);
    expect(await hints(o)).toEqual([]);
  });

  it("两笔合起来记成一笔的，也算记过了", async () => {
    const o = await make([{ name: "DEMO 路由器", quantity: 1 }, { name: "DEMO 网线", quantity: 1 }]);
    await mail(o.id, done("DEMO 路由器", "300"));
    await mail(o.id, done("DEMO 网线", "500"));
    expect(await hints(o)).toHaveLength(2);
    await book(o, { amount: "800", currency: "JPY", day: "2026-12-08", unitIds: (await units(o)).map((u) => u.id) });
    expect(await hints(o)).toEqual([]);
  });

  it("在包裹上记成「押金退回」的，也算记过了", async () => {
    const o = await make(undefined, { package: { trackingNo: "DEMORM0001" } });
    const id = await mail(o.id, done("DEMO 路由器", "700"));
    const fee = (amount: string) => call(db, "POST", `/api/packages/${o.packages[0].id}/costs`, { kind: "deposit_refund", amount, currency: "JPY", paidDay: "2026-12-06" });
    expect((await fee("100")).status).toBe(200);
    expect((await hints(o)).map((h) => h.mailIds)).toEqual([[id]]);
    expect((await fee("700")).status).toBe(200);
    expect(await hints(o)).toEqual([]);
  });

  it("说收到货才退的：写明没到账，不催；后来真退了，只提退了的那笔", async () => {
    const o = await make(undefined, { currency: "EUR", amount: "60", platform: "Amazon.de" });
    await mail(o.id, coming, { subject: "Your return of DEMO...", day: 2 });
    expect(await hints(o)).toEqual([expect.objectContaining({ amount: "50", currency: "EUR", done: false })]);
    expect(await tidy()).toBe(0);
    const id = await mail(o.id, "We've issued a refund of €48.00 for your order.", { subject: "Your refund has been issued", day: 9 });
    expect((await hints(o)).map((h) => [h.amount, h.done])).toEqual([["48", true]]);
    await skip([id]);
  });

  it("不用记：不再提，能撤销；没归到单子的、忽略掉的、不是退款信的不提", async () => {
    const o = await make();
    const id = await mail(o.id, done("DEMO 路由器"));
    await mail(null, done("DEMO 路由器"));
    await mail(o.id, done("DEMO 路由器", "999"), { status: "ignored" });
    await mail(o.id, done("DEMO 路由器", "888"), { subject: "已订购：“DEMO 路由器”" });
    expect((await all()).map((h) => h.mailIds)).toEqual([[id]]);
    expect((await skip([id])).status).toBe(200);
    expect(await all()).toEqual([]);
    expect((await skip([id], false)).status).toBe(200);
    expect(await all()).toHaveLength(1);
    expect((await skip([])).status).toBe(400);
    expect((await call(db, "POST", "/api/tidy/refund-mails", { mailIds: [id] })).status).toBe(400);
    expect((await skip(["11111111-1111-4111-8111-111111111111"])).status).toBe(404);
    await skip([id]);
  });

  it("两张重复的单合并：信跟到留下的那张；恢复合掉的那张，信跟回去，「不用记」也还在", async () => {
    const orderNo = "250-9609999-1000001";
    const keep = await make(undefined, { orderNo });
    const drop = await make();
    // 旧数据里同一个号写成了两样，后来都统一
    await db.update(orders).set({ orderNo: `订单编号 ${orderNo}`, mergeKey: `Amazon.co.jp｜订单编号 ${orderNo}` }).where(eq(orders.id, drop.id));
    const a = await mail(drop.id, done("DEMO 路由器", "310"), { day: 5 });
    const b = await mail(drop.id, done("DEMO 路由器", "320"), { day: 6 });
    expect((await call(db, "POST", "/api/orders/merge", { keepId: keep.id, dropIds: [drop.id], itemsFrom: keep.id })).status).toBe(200);
    expect((await hints(keep)).map((h) => h.mailIds)).toEqual([[b], [a]]);
    await skip([b]);
    expect((await hints(keep)).map((h) => h.mailIds)).toEqual([[a]]);
    const gone = await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, drop.id));
    expect((await call(db, "POST", "/api/trash/restore", { ids: gone.map((g) => g.id) })).json.failed).toEqual([]);
    expect(await hints(keep)).toEqual([]);
    expect((await hints(drop)).map((h) => h.mailIds)).toEqual([[a]]);
    await skip([a]);
  });

  it("单子取消了、没有货的不提", async () => {
    const o = await make();
    await mail(o.id, done("DEMO 路由器"));
    expect(await hints(o)).toHaveLength(1);
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, o.id));
    expect(await hints(o)).toEqual([]);
  });

  it("帮手看不到、也动不了", async () => {
    const helper = { kind: "member", id: "11111111-1111-4111-8111-111111111111", name: "DEMO 帮手", role: "helper" } as unknown as Identity;
    await runAs(helper, async () => {
      expect((await call(db, "GET", "/api/tidy/refund-mails")).status).toBe(403);
      expect((await skip(["11111111-1111-4111-8111-111111111111"])).status).toBe(403);
    });
  });
});
