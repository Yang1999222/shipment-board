/** 一个订单拆成几张单记（「号」和「号-2」），或者分几箱发：来信算在哪张上、金额怎么提示。单号、金额、商品全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
import type { MailFix, UnpricedOrders } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orderPackages, orders, packages, reviewItems } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder } from "../../server/services/orders.ts";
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
beforeEach(async () => {
  await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
});

const NO = "250-9300001-1000001";
const CUP = "DEMO 保温杯 480ml";
const BOX = "DEMO 收纳盒 大号 3 层";
const [T1, T2, T3] = ["JD9300000001", "JD9300000002", "JD9300000003"] as const;
const SPLIT = "review|split|demo0001";

const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const SUBJECT = { 确认: "已订购：“DEMO”", 发货: "已发货：“DEMO”", 签收: "已送达：“DEMO”" };
/** 不写单价：写了的话库存按单价算成本，「补价格」就不列这一单了 */
async function mail(kind: keyof typeof SUBJECT, lines: [name: string, quantity: number][], o: { track?: string; total?: number } = {}) {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `p${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: SUBJECT[kind], sender: kind === "确认" ? "auto-confirm@amazon.co.jp" : "shipment-tracking@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${NO}\n${lines.map(([name, q]) => `* ${name}\n数量: ${q}\n`).join("\n")}\n${o.track ? `运单号: ${o.track}\n` : ""}${o.total ? `总价 ${o.total} JPY\n` : ""}`,
  });
  if (!r.inserted) throw new Error("没存进去");
  const done = (await processSourceRecord(db, r.record.id)) as { ok: boolean; action?: string; orderId?: string; reviewItemId?: string };
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done;
}
/** 人手动录的一张 */
async function manual(o: { no?: string; accountKey?: string; items?: [string, number][]; track?: string; amount?: number; currency?: string } = {}) {
  const r = await createOrder(db, {
    platform: "Amazon.co.jp", orderNo: o.no ?? `${NO}-2`, ...(o.accountKey ? { accountKey: o.accountKey } : {}), ...(o.amount ? { amount: String(o.amount), currency: o.currency ?? "JPY" } : {}),
    items: (o.items ?? [[CUP, 1]]).map(([name, quantity]) => ({ name, quantity })), ...(o.track ? { package: { carrier: "京东", trackingNo: o.track, stage: "in_transit" as const } } : {}), actor: "user",
  });
  return (r.order as { id: string }).id;
}
const row = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
const amount = async (id: string) => ((v) => (v == null ? null : Number(v)))((await row(id)).amount);
const boxes = async (id: string) => (await db.select({ no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id))).map((p) => p.no).sort();
const goods = async (id: string) => Object.fromEntries((await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => [i.name, i.quantity]));
const count = async () => ({ 单: (await db.select().from(orders)).length, 包裹: (await db.select().from(packages)).length });
const asked = async () => (await db.select().from(reviewItems).where(eq(reviewItems.status, "open"))).map((r) => ({ reason: r.reason, 候选: (r.candidates as { id: string }[]).map((c) => c.id).sort() }));
const hints = async () => Object.fromEntries(((await ok("GET", "/api/stock/unpriced")) as UnpricedOrders).orders.flatMap((o) => (o.mailed.length ? [[o.orderId, o.mailed.map((m) => `${m.amount} ${m.currency} ${m.what}`)]] : [])));
const fixes = async () => ((await ok("GET", "/api/stock/mail-check")).fixes as MailFix[]).map((f) => ({ id: f.orderId, 件数: f.lines.map((l) => [l.from, l.to]), 金额: f.amount ? [f.amount.from, f.amount.amount, f.amount.what] : null }));

const APART = [["「号-2」", { no: `${NO}-2` }], ["核实队列里拆分新建的", { no: NO, accountKey: SPLIT }]] as const;

describe("第二个包裹已经记在分开的那张上", () => {
  it.each(APART)("%s：它的发货信、签收信都更新那一张，整号那张不多挂一个包裹", async (_, split) => {
    const a = (await mail("发货", [[CUP, 1]], { track: T1 })).orderId!;
    const b = await manual({ ...split, track: T2 });
    const was = await row(a);
    expect((await mail("发货", [[CUP, 1]], { track: T2, total: 1000 })).orderId).toBe(b);
    expect((await mail("签收", [[CUP, 1]], { track: T2 })).orderId).toBe(b);
    expect([await boxes(a), await boxes(b), await count()]).toEqual([[T1], [T2], { 单: 2, 包裹: 2 }]);
    expect([await goods(a), await goods(b)]).toEqual([{ [CUP]: 1 }, { [CUP]: 1 }]);
    expect((await row(a)).latestSummary).toBe(was.latestSummary);
    expect((await row(b)).latestSummary).toBe("已签收");
    expect(await fixes()).toEqual([]);
    // 自己的包裹、谁都没记的包裹，还是进整号那张
    expect((await mail("签收", [[CUP, 1]], { track: T1 })).orderId).toBe(a);
    expect((await mail("发货", [[CUP, 1]], { track: T3 })).orderId).toBe(a);
    expect(await boxes(a)).toEqual([T1, T3]);
  });

  it("旧版本已经多挂过一个的：两张都更新，不再多挂", async () => {
    const a = (await mail("发货", [[CUP, 1]], { track: T1 })).orderId!;
    await mail("发货", [[CUP, 1]], { track: T2 });
    const b = await manual({ track: T2 });
    const was = [await boxes(a), await boxes(b), await count()];
    expect((await mail("签收", [[CUP, 1]], { track: T2 })).orderId).toBe(b);
    expect([await boxes(a), await boxes(b), await count()]).toEqual(was);
  });

  it("同号的已经有两张、包裹记在「号-2」上：进「号-2」，不进核实队列", async () => {
    await mail("发货", [[CUP, 1]], { track: T1 });
    const c = await manual({ no: `${NO}-9` });
    await db.update(orders).set({ orderNo: `订单编号 ${NO}`, mergeKey: "demo" }).where(eq(orders.id, c));
    const b = await manual({ track: T2 });
    expect((await mail("发货", [[CUP, 1]], { track: T2 })).orderId).toBe(b);
    expect([await boxes(b), await asked()]).toEqual([[T2], []]);
  });

  it("分开的那张取消了：照旧进整号那张", async () => {
    const a = (await mail("发货", [[CUP, 1]], { track: T1 })).orderId!;
    const b = await manual({ track: T2 });
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, b));
    expect((await mail("发货", [[CUP, 1]], { track: T2 })).orderId).toBe(a);
  });
});

describe("只有「号-2」，没有整号那张", () => {
  it("确认信比记着的多：不新建，进核实队列让人定；点「关联」不多一张", async () => {
    const b = await manual({ track: T2, amount: 1000 });
    const r = await mail("确认", [[CUP, 2]], { total: 2000 });
    expect([r.action, await count(), await amount(b)]).toEqual(["review_enqueued", { 单: 1, 包裹: 1 }, 1000]);
    expect(await asked()).toEqual([{ reason: "split_parts_only", 候选: [b] }]);
    // 队列里写明是哪一张，不是只给「确认采用」
    const { reviewItems: list } = await ok("GET", "/api/review-items") as { reviewItems: { id: string; known: { orderId: string; name: string }[]; sameTracking: boolean }[] };
    expect(list.map((i) => [i.id, i.known.map((k) => [k.orderId, k.name]), i.sameTracking])).toEqual([[r.reviewItemId, [[b, `${NO}-2`]], false]]);
    await ok("POST", `/api/review-items/${r.reviewItemId}/resolve`, { action: "link_existing", targetOrderId: b });
    expect([await count(), await goods(b), await amount(b), await asked()]).toEqual([{ 单: 1, 包裹: 1 }, { [CUP]: 1 }, 1000, []]);
  });

  it.each([["两张都是分开的", 1], ["一张就记全了", 2]])("确认信里的都已经记着了（%s）：不新建，也不用人管", async (_, each) => {
    const ids = [await manual({ items: [[CUP, each]] }), ...(each === 1 ? [await manual({ no: `${NO}-1` })] : [])];
    expect((await mail("确认", [[CUP, 2]], { total: 2000 })).action).toBe("order_known");
    expect([(await count()).单, await asked()]).toEqual([ids.length, []]);
  });

  it("件数够、但有一样没记：让人定", async () => {
    await manual({ items: [[CUP, 2]] });
    expect((await mail("确认", [[CUP, 1], [BOX, 1]])).action).toBe("review_enqueued");
    expect((await count()).单).toBe(1);
  });

  it("它自己那个包裹的发货信：更新它，不新建", async () => {
    const b = await manual({ track: T2 });
    expect((await mail("发货", [[CUP, 1]], { track: T2, total: 1000 })).orderId).toBe(b);
    expect(await count()).toEqual({ 单: 1, 包裹: 1 });
  });

  it("发货信看不出是不是它的（它还没填快递单号，或者信里没写）：让人定，不新建", async () => {
    const b = await manual();
    expect((await mail("发货", [[CUP, 1]], { track: T1 })).action).toBe("review_enqueued");
    await db.delete(reviewItems);
    await db.delete(orders).where(eq(orders.id, b));
    const c = await manual({ track: T2 });
    expect((await mail("签收", [[CUP, 1]])).action).toBe("review_enqueued");
    expect([(await count()).单, await asked()]).toEqual([1, [{ reason: "split_parts_only", 候选: [c] }]]);
  });

  it("它的包裹是别的：这是还没记的那一箱，照旧新建整号那张", async () => {
    const b = await manual({ track: T2 });
    const r = await mail("发货", [[CUP, 1]], { track: T1, total: 1000 });
    expect(r.action).toBe("order_created");
    expect([await boxes(r.orderId!), await amount(r.orderId!), await boxes(b)]).toEqual([[T1], 1000, [T2]]);
  });

  it("「号-2」取消了：照旧新建", async () => {
    const b = await manual();
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, b));
    expect((await mail("确认", [[CUP, 2]], { total: 2000 })).action).toBe("order_created");
  });
});

describe("没有确认信、一单分两箱发，金额只记了第一箱的", () => {
  const two = async () => {
    const a = (await mail("发货", [[CUP, 1]], { track: T1, total: 1000 })).orderId!;
    expect(await amount(a)).toBe(1000);
    await mail("发货", [[CUP, 1]], { track: T2, total: 1200 });
    return a;
  };

  it("「按邮件核对」列出加起来的数，点了才改；改完不再列；第三箱来了再列", async () => {
    const a = await two();
    expect(await amount(a)).toBe(1000);
    expect(await fixes()).toEqual([{ id: a, 件数: [], 金额: ["1000", "2200", "2 封发货信加起来"] }]);
    await ok("POST", "/api/stock/mail-check", { apply: [a] });
    expect([await amount(a), await fixes()]).toEqual([2200, []]);
    await mail("发货", [[CUP, 1]], { track: T3, total: 500 });
    expect((await fixes()).map((f) => f.金额)).toEqual([["2200", "2700", "3 封发货信加起来"]]);
  });

  it("人手动录、没填金额，从第一封信自动补上的：一样列", async () => {
    const a = await manual({ no: NO });
    await mail("发货", [[CUP, 1]], { track: T1, total: 1000 });
    expect(await amount(a)).toBe(1000);
    await mail("发货", [[CUP, 1]], { track: T2, total: 1200 });
    expect((await fixes()).map((f) => f.金额)).toEqual([["1000", "2200", "2 封发货信加起来"]]);
  });

  it.each([["录单时填的", true], ["后来改的", false]])("人填过的金额（%s）不动，也不列", async (_, birth) => {
    const a = birth ? await manual({ no: NO, amount: 1000 }) : (await mail("发货", [[CUP, 1]], { track: T1, total: 1000 })).orderId!;
    if (birth) await mail("发货", [[CUP, 1]], { track: T1, total: 1000 });
    else for (const v of ["999", "1000"]) await ok("PATCH", `/api/orders/${a}`, { amount: v, currency: "JPY" });
    await mail("发货", [[CUP, 1]], { track: T2, total: 1200 });
    expect([await amount(a), (await fixes()).filter((f) => f.金额)]).toEqual([1000, []]);
  });

  it("点过「不用改」的不再列；确认信来了按确认信，也不列", async () => {
    const a = await two();
    await ok("POST", "/api/stock/mail-check", { keep: [a] });
    expect(await fixes()).toEqual([]);
    await client.exec("truncate orders, packages, source_records, audit_logs cascade");
    const b = await two();
    await mail("确认", [[CUP, 2]], { total: 2500 });
    expect([await amount(b), await fixes()]).toEqual([2500, []]);
  });

  it("登记的数和哪几箱都对不上：不知道是哪来的，不列", async () => {
    const a = await two();
    await db.update(orders).set({ amount: "1100" }).where(eq(orders.id, a));
    expect(await fixes()).toEqual([]);
  });

  it("第二箱另外记在「号-2」上：不叫人把它的钱加到整号那张", async () => {
    const a = (await mail("发货", [[CUP, 1]], { track: T1, total: 1000 })).orderId!;
    const b = await manual({ track: T2 });
    await mail("发货", [[CUP, 1]], { track: T2, total: 1200 });
    expect([await amount(a), await amount(b), await fixes()]).toEqual([1000, null, []]);
  });
});

describe("一张有金额、一张空着，确认信写了整单 2000", () => {
  /** 整号那张、分开那张 */
  const pair = async (split: { no: string; accountKey?: string }, [x, y]: [number | null, number | null], currency = "JPY") => {
    const a = (await mail("发货", [[CUP, 1]], { track: T1 })).orderId!;
    if (x) await db.update(orders).set({ amount: String(x), currency }).where(eq(orders.id, a));
    const b = await manual({ ...split, track: T2, ...(y ? { amount: y, currency } : {}) });
    return { a, b };
  };

  it.each(APART)("%s 有 800：整号那张空着，补价格里列出 1200，不自动填", async (_, split) => {
    const { a, b } = await pair(split, [null, 800]);
    await mail("确认", [[CUP, 2]], { total: 2000 });
    expect([await amount(a), await amount(b), await hints()]).toEqual([null, 800, { [a]: ["1200 JPY 整单 2000 减去另一张的 800"] }]);
  });

  it.each(APART)("%s 空着、整号那张是人填的 1500：列出 500", async (_, split) => {
    const { a, b } = await pair(split, [null, null]);
    await ok("PATCH", `/api/orders/${a}`, { amount: "1500", currency: "JPY" });
    await mail("确认", [[CUP, 2]], { total: 2000 });
    expect([await amount(a), await amount(b), await hints()]).toEqual([1500, null, { [b]: ["500 JPY 整单 2000 减去另一张的 1500"] }]);
  });

  it("没有确认信：「号-2」的包裹不算，整号那张按自己那一箱的合计补上", async () => {
    const { a, b } = await pair({ no: `${NO}-2` }, [null, 800]);
    await mail("发货", [[CUP, 1]], { track: T2, total: 800 });
    expect([await amount(a), await hints()]).toEqual([null, {}]);
    await mail("发货", [[CUP, 1]], { track: T1, total: 1200 });
    expect([await amount(a), await amount(b), await hints(), await fixes()]).toEqual([1200, 800, {}, []]);
  });

  it("三张里有两张空着：分不出各是多少，不列；填好一张就列剩下的", async () => {
    const { a, b } = await pair({ no: `${NO}-2` }, [null, 800]);
    const c = await manual({ no: `${NO}-3`, track: T3 });
    await mail("确认", [[CUP, 3]], { total: 2000 });
    expect(await hints()).toEqual({});
    await db.update(orders).set({ amount: "700", currency: "JPY" }).where(eq(orders.id, c));
    expect(await hints()).toEqual({ [a]: ["500 JPY 整单 2000 减去另外几张的 1500"] });
    void b;
  });

  it("币种不一样，或者另一张已经不比整单少：不列", async () => {
    await pair({ no: `${NO}-2` }, [null, 800], "USD");
    await mail("确认", [[CUP, 2]], { total: 2000 });
    expect(await hints()).toEqual({});
    const [b] = await db.select().from(orders).where(eq(orders.orderNo, `${NO}-2`));
    await db.update(orders).set({ amount: "2000", currency: "JPY" }).where(inArray(orders.id, [b!.id]));
    expect(await hints()).toEqual({});
  });
});
