/* eslint-disable @typescript-eslint/no-explicit-any */
/** 退款信里写着、还没记的钱（v3.14.0）：给提示，点了才记；记过的、不用记的不再提。单号、商品、金额全是编的。 */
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

  const two = () => make([{ name: "DEMO 路由器", quantity: 1 }, { name: "DEMO 网线", quantity: 1 }]);
  const sums = async (o: any) => (await hints(o)).map((h) => `${h.amount}${h.done ? "" : " 没到账"}`);
  const later = (name: string, amount: string) => `收到您退回的商品后，我们会退款。\n商品： ${name}     数量： 1\n预计退款总额：￥${amount}`;
  const quiet = async (o: any) => { for (const h of await hints(o)) await skip(h.mailIds); };

  it("别的事退回来的钱，不会把没记的退款盖掉：另一件手动记过更多的、包裹上退过押金的", async () => {
    const o = await two();
    const [router] = (await units(o)).filter((u) => u.name === "DEMO 路由器");
    await book(o, { amount: "3000", currency: "JPY", day: "2026-12-01", unitIds: [router.id] });
    await mail(o.id, done("DEMO 网线"));
    expect(await sums(o)).toEqual(["1200"]);
    await quiet(o);
    const p = await make(undefined, { package: { trackingNo: "DEMORM0002" } });
    await call(db, "POST", `/api/packages/${p.packages[0].id}/costs`, { kind: "deposit_refund", amount: "3000", currency: "JPY", paidDay: "2026-12-06" });
    await mail(p.id, done("DEMO 路由器"));
    expect(await sums(p)).toEqual(["1200"]);
    await quiet(p);
  });

  it("手动记过再来信：一样多的、拆成两次记的、照信记时多填了一点的，都算记过了", async () => {
    for (const amounts of [["1200"], ["500", "700"], ["1250"]]) {
      const o = await two();
      const [u] = (await units(o)).filter((x) => x.name === "DEMO 网线");
      for (const amount of amounts) await book(o, { amount, currency: "JPY", day: "2026-12-05", unitIds: [u.id] });
      await mail(o.id, done("DEMO 网线"));
      expect([amounts, await sums(o)]).toEqual([amounts, []]);
    }
  });

  it("一行几件：手动记在另一件上的，也算记过了", async () => {
    const o = await make([{ name: "DEMO 网线", quantity: 3 }]);
    const list = (await units(o)).sort((a, b) => a.seq - b.seq);
    await book(o, { amount: "500", currency: "JPY", day: "2026-12-01", unitIds: [list[2].id] });
    await book(o, { amount: "1200", currency: "JPY", day: "2026-12-05", unitIds: [list[1].id] });
    await mail(o.id, done("DEMO 网线"));
    expect(await sums(o)).toEqual([]);
  });

  it("先来的信没写是哪件：两件各退一样多的还是两笔；认得出是哪件的，跟着写上", async () => {
    const o = await two();
    const a = await mail(o.id, done("DEMO 路由器"), { day: 5 });
    const b = await mail(o.id, done("DEMO 网线"), { day: 6 });
    const c = await mail(o.id, "您的退款已处理。退款总额：￥1,200", { day: 7 });
    const list = await hints(o);
    expect(list.map((h) => h.mailIds)).toEqual([[c, b], [a]]);
    expect(list.map((h) => h.unitIds.length)).toEqual([1, 1]);
    await quiet(o);
  });

  it("说已退的信之后又来一封说收到货再退的：还是已退，日期照已退的那封", async () => {
    const o = await two();
    await mail(o.id, done("DEMO 网线"), { day: 5 });
    await mail(o.id, later("DEMO 网线", "1,200"), { day: 8 });
    expect((await hints(o)).map((h) => [h.amount, h.done, h.day])).toEqual([["1200", true, "2026-12-05"]]);
    await quiet(o);
  });

  it("两件都说会退：一件退到了，另一件还提着", async () => {
    const o = await two();
    await mail(o.id, later("DEMO 路由器", "4,000"), { day: 2 });
    await mail(o.id, later("DEMO 网线", "900"), { day: 3 });
    expect((await sums(o)).sort()).toEqual(["4000 没到账", "900 没到账"]);
    await mail(o.id, done("DEMO 网线", "880"), { day: 6 });
    expect((await sums(o)).sort()).toEqual(["4000 没到账", "880"]);
    const h = (await hints(o)).find((x) => x.done)!;
    await book(o, h);
    expect(await sums(o)).toEqual(["4000 没到账"]);
    await quiet(o);
  });

  it("记过以后改件数、货退回去出了库，不会又提一遍", async () => {
    const o = await make([{ name: "DEMO 网线", quantity: 3 }]);
    await mail(o.id, done("DEMO 网线"));
    const [h] = await hints(o);
    expect((await book(o, h!, true)).status).toBe(200);
    for (const quantity of [2, 1, 3]) {
      await client.query("update order_items set quantity = $1 where order_id = $2", [quantity, o.id]);
      await units(o);
      expect([quantity, await sums(o)]).toEqual([quantity, []]);
    }
  });

  it("照信记时改了数，也算记过了，不再提；删掉那笔又提，放回来又不提", async () => {
    const o = await two();
    const id = await mail(o.id, done("DEMO 网线"));
    const [h] = await hints(o);
    const r = await call(db, "POST", `/api/stock/refunds/${o.id}`, { amount: "1100", currency: "JPY", paidDay: h!.day, unitIds: h!.unitIds, back: false, mailIds: h!.mailIds });
    expect([r.status, await sums(o)]).toEqual([200, []]);
    // 另一件一样多的，照样提
    await mail(o.id, done("DEMO 路由器", "1,100"), { day: 7 });
    expect(await sums(o)).toEqual(["1100"]);
    await quiet(o);
    const undo = (verb: string) => call(db, "POST", `/api/stock/refunds/${o.id}/${verb}`, { ids: r.json.ids });
    expect((await undo("remove")).status).toBe(200);
    expect((await hints(o)).map((x) => x.mailIds)).toEqual([[id]]);
    expect((await undo("restore")).status).toBe(200);
    expect(await sums(o)).toEqual([]);
  });

  it("还没到账就先记了的，后来说已退的信数不一样，也不再提", async () => {
    const o = await two();
    await mail(o.id, later("DEMO 网线", "900"), { day: 3 });
    const [h] = await hints(o);
    expect((await call(db, "POST", `/api/stock/refunds/${o.id}`, { amount: "900", currency: "JPY", paidDay: h!.day, unitIds: h!.unitIds, back: false, mailIds: h!.mailIds })).status).toBe(200);
    expect(await sums(o)).toEqual([]);
    await mail(o.id, done("DEMO 网线", "880"), { day: 6 });
    expect(await sums(o)).toEqual([]);
  });

  it("照信记到一半，别处已经记过、点过「不用记」：拦下来，不记第二遍", async () => {
    const o = await two();
    await mail(o.id, done("DEMO 网线"));
    const [h] = await hints(o);
    const save = () => call(db, "POST", `/api/stock/refunds/${o.id}`, { amount: "1190", currency: "JPY", paidDay: h!.day, unitIds: h!.unitIds, back: false, mailIds: h!.mailIds });
    const r = await book(o, h!);
    const again = await save();
    expect([again.status, again.json.message]).toEqual([409, expect.stringContaining("已经记过")]);
    const kept = (await call(db, "GET", `/api/stock/refunds/${o.id}`)).json.refunds as any[];
    expect(kept.map((x) => x.amount)).toEqual(["1200"]);
    await call(db, "POST", `/api/stock/refunds/${o.id}/remove`, { ids: r.json.ids });
    await skip(h!.mailIds);
    expect((await save()).status).toBe(409);
    await skip(h!.mailIds, false);
    expect((await save()).status).toBe(200);
  });

  it("记过退款的那件成了多出来的，也不会又提一遍", async () => {
    const o = await make([{ name: "DEMO 网线", quantity: 2 }]);
    const list = await units(o);
    expect((await call(db, "POST", "/api/stock/list", { unitIds: list.map((u) => u.id), price: "300" })).status).toBe(200);
    await mail(o.id, done("DEMO 网线"));
    await book(o, { amount: "1200", currency: "JPY", day: "2026-12-05", unitIds: [list.find((u) => u.seq === 2).id] });
    expect(await sums(o)).toEqual([]);
    await client.query("update order_items set quantity = 1 where order_id = $1", [o.id]);
    expect((await units(o)).filter((u) => u.surplus).map((u) => u.seq)).toEqual([2]);
    expect(await sums(o)).toEqual([]);
  });

  it("写的是信里退的那一样的名字，不是这一单的头一样", async () => {
    const o = await make([{ name: "DEMO 路由器", quantity: 1 }, { name: "DEMO 网线", quantity: 1 }, { name: "DEMO 台灯", quantity: 1 }]);
    const name = async () => { const [h] = await hints(o); await skip(h!.mailIds); return h!.name; };
    await mail(o.id, done("DEMO 台灯"));
    expect(await name()).toBe("DEMO 台灯");
    await mail(o.id, "您的退款已处理。退款总额：￥300", { day: 8 });
    expect(await name()).toMatch(/^DEMO .+ 等 3 种$/);
  });

  it("选哪几件：一行几件信里没写数的不替人选；分在两个包裹里的，全退才都选上", async () => {
    const pieces = async (o: any) => { const [h] = await hints(o); await skip(h!.mailIds); return [h!.unitIds.length, h!.name]; };
    const three = await make([{ name: "DEMO 网线", quantity: 3 }, { name: "DEMO 路由器", quantity: 1 }]);
    await mail(three.id, "已为您￥1,200成功办理退款。\n商品： DEMO 网线");
    expect((await pieces(three))[0]).toBe(0);
    await mail(three.id, done("DEMO 网线", "1,300", "质量问题", 2));
    expect((await pieces(three))[0]).toBe(2);
    const boxes = () => make(undefined, { items: undefined, parcels: ["A", "B"].map((x) => ({ trackingNo: `DEMORM1${n}${x}`, items: [{ name: "DEMO 杯", quantity: 1 }] })) });
    const [one, all] = [await boxes(), await boxes()];
    await mail(one.id, done("DEMO 杯"));
    await mail(all.id, done("DEMO 杯", "1,200", "质量问题", 2));
    expect([await pieces(one), await pieces(all)]).toEqual([[0, "DEMO 杯"], [2, "DEMO 杯"]]);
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
