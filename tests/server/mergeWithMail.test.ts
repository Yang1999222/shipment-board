/**
 * v3.7 合并重复的单（orders/merge.ts）和收信的新规则（件数加起来、人填的金额不改、按邮件核对、转运费）碰在一起：
 * 信都真的走一遍收信，单都从真的入口建，合并、恢复、核对都走接口。单号、金额、商品全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import type { ForwarderFee } from "../../shared/contracts/forwarderFees.ts";
import type { MailFix, StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, deletedShipments, fxRates, orderItems, orderPackages, orders, packages, reviewItems, salesChannels, sourceRecords } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const NO = "250-9600001-1000001";
const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
const [T1, T2, T3] = ["JD9600000001", "JD9600000002", "JD9600000003"] as const;

let db: AppDb;
let client: PGlite;
let clear = "";
let n = 0;
const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const empty: string[] = [];
  for (const { t } of await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public'")) if (!/migrations$/.test(t) && !(await rowsOf(`select 1 from "${t}" limit 1`)).length) empty.push(`"${t}"`);
  clear = `truncate ${empty.join(", ")} cascade`;
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec(clear);
  n = 0;
  // 1 日元 = 0.05 元
  await db.insert(fxRates).values({ day: "2026-12-01", source: "history", fetchedAt: new Date(), rates: { USD: "1", CNY: "7", JPY: "140" } });
});

// —— 走接口 ——
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
type Line = [name: string, quantity: number, price?: number];

/** 人手动录的一张。同一个单号现在录不进第二张，先用别的号录，再改成旧版本留下的那种（前面多了字）。 */
async function manual(items: Line[], o: { amount?: string; track?: string; no?: string } = {}) {
  const { order } = await ok("POST", "/api/orders", {
    platform: "Amazon.co.jp", orderNo: `250-9699999-${String(1_000_000 + ++n)}`, status: "待发货", ...(o.amount ? { amount: o.amount, currency: "JPY" } : {}), orderedAt: "2026-12-02",
    items: items.map(([name, quantity]) => ({ name, quantity })), ...(o.track ? { package: { carrier: "京东", trackingNo: o.track, stage: "in_transit" } } : {}),
  });
  const orderNo = o.no ?? `订单编号 ${NO}`;
  await db.update(orders).set({ orderNo, mergeKey: `Amazon.co.jp｜${orderNo}` }).where(eq(orders.id, order.id));
  return order.id as string;
}

const SUBJECT = { 确认: "已订购：“DEMO”", 发货: "已发货：“DEMO”", 签收: "已送达：“DEMO”", 退货: "您的退货已送达：“DEMO”" };
type Reply = { ok: boolean; action?: string; orderId?: string; reviewItemId?: string };
/** 来一封信，真的处理一遍 */
async function mail(kind: keyof typeof SUBJECT, lines: Line[], o: { track?: string; total?: number } = {}): Promise<Reply> {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: SUBJECT[kind], sender: kind === "确认" ? "auto-confirm@amazon.co.jp" : "shipment-tracking@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${NO}\n${lines.map(([name, q, price]) => `* ${name}\n数量: ${q}\n${price ?? 1000} JPY\n`).join("\n")}\n${o.track ? `运单号: ${o.track}\n` : ""}${o.total ? `总价 ${o.total} JPY\n` : ""}`,
  });
  if (!r.inserted) throw new Error("没存进去");
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, r.record.id));
  const done = (await processSourceRecord(db, r.record.id)) as Reply;
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done;
}
/** 第一封信自动建的单 */
async function born(...first: Parameters<typeof mail>) {
  const r = await mail(...first);
  if (r.action !== "order_created") throw new Error(`前提不成立：没有自动建单 ${JSON.stringify(r)}`);
  return r.orderId!;
}
/** 转运商的一封信 */
async function bill(track: string, cny: number, subject = "货物已准备好派送") {
  const [r] = await db.insert(sourceRecords).values({ source: "qq_mail", externalId: `f${++n}`, dedupeKey: `f${n}`, receivedAt: new Date(Date.UTC(2026, 11, 6, 0, n)), subject, sender: "Buy&Ship <notify@buyandship.example>", rawText: `运单号 ${track}\n计费重量 1.2 kg\n应付金额 CNY ${cny}`, processStatus: "processed", processResult: { action: "order_updated" } }).returning();
  return r!.id;
}
const bills = async () => ((await ok("GET", "/api/tidy/forwarder-fees")).items as ForwarderFee[]).map((f) => f.mailId);

const merge = (keepId: string, dropId: string, itemsFrom = keepId) => ok("POST", "/api/orders/merge", { keepId, dropIds: [dropId], itemsFrom });
const back = async (orderId: string) => {
  const ids = (await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, orderId))).map((r) => r.id);
  const r = await ok("POST", "/api/trash/restore", { ids });
  if (!ids.length || r.failed.length) throw new Error(`恢复失败 ${JSON.stringify(r)}`);
};
const drop = async (orderId: string) => {
  const [l] = await db.select().from(orderPackages).where(eq(orderPackages.orderId, orderId));
  const r = await ok("POST", "/api/shipments/delete", { items: [{ orderId, ...(l ? { packageId: l.packageId } : {}) }] });
  if (r.deleted.length !== 1) throw new Error(`没删掉 ${JSON.stringify(r)}`);
};
const fixes = async () => ((await ok("GET", "/api/stock/mail-check")).fixes as MailFix[]).map((f) => ({ id: f.orderId, lines: f.lines.map((l) => [l.name, l.from, l.to]), amount: f.amount ? [f.amount.from, f.amount.amount] : null }));

// —— 看结果 ——
const ids = async () => (await db.select({ id: orders.id }).from(orders)).map((o) => o.id).sort();
const goods = async (id: string) => Object.fromEntries((await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => [i.name, i.quantity]));
const amount = async (id: string) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  return o!.amount == null ? null : Number(o!.amount);
};
const boxes = async (id: string) => (await db.select({ no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id))).map((p) => p.no).sort();
const look = async (id: string) => ({ goods: await goods(id), amount: await amount(id), boxes: await boxes(id) });

/** 找不到主人的行。 */
async function orphans() {
  const ID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
  const list = await rowsOf<{ what: string }>(`
    select '包裹没有单 ' || coalesce(tracking_no, '') as what from packages p where not exists (select 1 from order_packages l where l.package_id = p.id)
    union all select '费用没地方看 ' || kind from cost_entries c where scope_type = 'package' and not exists (select 1 from order_packages l where l.package_id = c.scope_id)
    union all select '件的费用没主人' from cost_entries c where scope_type = 'unit' and not exists (select 1 from stock_units u where u.id = c.scope_id)
    union all select '轨迹没主人 ' || summary from events e where (object_type = 'order' and not exists (select 1 from orders o where o.id = e.object_id)) or (object_type = 'package' and not exists (select 1 from packages p where p.id = e.object_id))
    union all select '待办没主人 ' || title from tasks e where (object_type = 'order' and not exists (select 1 from orders o where o.id = e.object_id)) or (object_type = 'package' and not exists (select 1 from packages p where p.id = e.object_id))
    union all select '件坐在别的单的包裹里' from stock_units u join order_items i on i.id = u.order_item_id where u.package_id is not null and not exists (select 1 from order_packages l where l.package_id = u.package_id and l.order_id = i.order_id)
    union all select '信记着没有的单、包裹 ' || k.key from source_records s, jsonb_each_text(s.process_result) k where k.key in ('orderId', 'packageId') and not exists (select 1 from orders o where o.id::text = k.value) and not exists (select 1 from packages p where p.id::text = k.value)
    union all select '核实项记着没有的单' from review_items r, regexp_matches(r.candidates::text || coalesce(r.resolution::text, ''), '${ID}', 'g') m where r.status = 'open' and not exists (select 1 from orders o where o.id::text = m[1])`);
  return list.map((r) => r.what);
}

/** 在手没卖的件数、占用资金（人民币）、有没有找不到主人的行。 */
async function healthy(want: { 件: number; 占用: number; 没成本?: number }) {
  const page = (await ok("GET", "/api/stock?size=200")) as StockPage;
  expect({ 件: page.units.length, 占用: Number(page.capital!.total), 没成本: page.uncosted ?? 0 }, "库存").toEqual({ 没成本: 0, ...want });
  const off = await rowsOf<{ name: string; quantity: number; n: number }>(`select i.name, i.quantity, count(u.id)::int as n from order_items i join orders o on o.id = i.order_id left join stock_units u on u.order_item_id = i.id and not u.surplus where not i.cancelled and o.status not like '%已取消%' group by i.id having count(u.id) <> i.quantity`);
  expect(off, "件数和库存对不上的商品").toEqual([]);
  expect(await orphans(), "找不到主人的行").toEqual([]);
  expect(await reconcileStock(db), "再对一次账还有变化").toBeFalsy();
}
/** 每张单的样子 + 库存 */
async function everything() {
  const page = (await ok("GET", "/api/stock?size=200")) as StockPage;
  return { orders: Object.fromEntries(await Promise.all((await ids()).map(async (id) => [id, { ...(await look(id)), units: page.units.filter((u) => u.orderId === id).length }]))), capital: page.capital };
}

describe("1 合并后又来信", () => {
  it("人录的留着、填过金额：重发的确认信、另一个包裹的发货信、退货信，件数和金额都不动，包裹加上", async () => {
    const m = await born("确认", [[CUP, 2, 1500]], { total: 3000 });
    const h = await manual([[CUP, 2]], { amount: "2800" });
    await merge(h, m);
    await mail("发货", [[CUP, 1, 1500]], { track: T1 });
    await healthy({ 件: 2, 占用: 140 });
    expect((await mail("确认", [[CUP, 2, 1500]], { total: 3000 })).orderId).toBe(h);
    expect((await mail("发货", [[CUP, 1, 1500]], { track: T2 })).orderId).toBe(h);
    expect(await look(h)).toEqual({ goods: { [CUP]: 2 }, amount: 2800, boxes: [T1, T2] });
    expect((await mail("退货", [[CUP, 1, 1500]], { track: T1 })).orderId).toBe(h);
    expect(await look(h)).toEqual({ goods: { [CUP]: 2 }, amount: 2800, boxes: [T1, T2] });
    expect(await ids()).toEqual([h]);
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 2, 占用: 140 });
  });

  it("退货信带着另一个单号：和没合并过的单一样处理", async () => {
    const run = async (twice: boolean) => {
      await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
      const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
      if (twice) await merge(m, await manual([[CUP, 1]]));
      const r = await mail("退货", [[CUP, 1]], { track: T3 });
      return { action: r.action, same: r.orderId === m, ...(await look(m)) };
    };
    const plain = await run(false);
    expect(await run(true)).toEqual(plain);
  });

  it.each([["录单时填的", false], ["后来补填的", true]])("邮件建的留着、金额是从合掉的人录那张带过来的（%s）：来信不盖掉，也不提示改", async (_, later) => {
    const m = await born("发货", [[CUP, 2, 1500]], { track: T1 });
    expect(await amount(m)).toBeNull();
    const h = await manual([[CUP, 2]], later ? {} : { amount: "2800" });
    if (later) await ok("PATCH", `/api/orders/${h}`, { amount: "2800", currency: "JPY" });
    expect((await merge(m, h)).filled).toContain("金额");
    expect(await amount(m)).toBe(2800);
    await mail("确认", [[CUP, 2, 1500]], { total: 3000 });
    await mail("发货", [[CUP, 1, 1500]], { track: T2, total: 1500 });
    expect(await look(m)).toEqual({ goods: { [CUP]: 2 }, amount: 2800, boxes: [T1, T2] });
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 2, 占用: 140 });
  });

  it("人填的金额隔了两层合并带过来：来信也不盖掉", async () => {
    const m = await born("发货", [[CUP, 2, 1500]], { track: T1 });
    const h = await manual([[CUP, 2]], { amount: "2800" });
    const x = await manual([[CUP, 2]], { no: `\u202b${NO}` });
    // 合前两张的时候，第三张还不是这个号（同号的还有别的单时，整单金额不补给其中一张，见下一条）
    await db.update(orders).set({ orderNo: "250-9688888-1000001" }).where(eq(orders.id, m));
    await merge(x, h);
    await db.update(orders).set({ orderNo: NO }).where(eq(orders.id, m));
    await merge(m, x);
    await mail("确认", [[CUP, 2, 1500]], { total: 3000 });
    expect(await look(m)).toEqual({ goods: { [CUP]: 2 }, amount: 2800, boxes: [T1] });
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 2, 占用: 140 });
  });

  // 第一步同号的还有第三张，整单金额不补给其中一张；第二步号不再共用了，从最近删除里找回来（mergeMoney.ts）
  it("三张分两步合、只有先合掉的那张填过金额：合完还是人填的 2800，不变成信里的数", async () => {
    const m = await born("发货", [[CUP, 2, 1500]], { track: T1 });
    const h = await manual([[CUP, 2]], { amount: "2800" });
    const x = await manual([[CUP, 2]], { no: `\u202b${NO}` });
    await merge(x, h);
    await merge(m, x);
    await mail("确认", [[CUP, 2, 1500]], { total: 3000 });
    expect(await amount(m)).toBe(2800);
  });

  it("三张分两步合、填过金额的先并进留着的那张：最后一步补上；恢复要倒着来，恢复了金额就退掉", async () => {
    const m = await born("发货", [[CUP, 2, 1500]], { track: T1 });
    const h = await manual([[CUP, 2]], { amount: "2800" });
    const x = await manual([[CUP, 2]], { no: `\u202b${NO}` });
    await merge(m, h);
    expect(await amount(m)).toBeNull();
    const r = await merge(m, x);
    expect(r.filled).toContain("金额");
    await mail("确认", [[CUP, 2, 1500]], { total: 3000 });
    expect(await amount(m)).toBe(2800);
    await healthy({ 件: 2, 占用: 140 });
    await expect(back(h)).rejects.toThrow("恢复失败");
    await back(x);
    expect(await amount(m)).toBeNull();
    await back(h);
    expect([await amount(m), await amount(h), await amount(x)]).toEqual([null, 2800, null]);
    // 邮件那张信里写了单价，3000 日元
    await healthy({ 件: 6, 占用: 290, 没成本: 2 });
  });

  it("四张分三步合、有两张填过不同的金额：不猜，说清楚；一样的就补上", async () => {
    const run = async (second: string) => {
      await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
      const m = await born("发货", [[CUP, 2, 1500]], { track: T1 });
      const h = await manual([[CUP, 2]], { amount: "2800" });
      const x = await manual([[CUP, 2]], { no: `\u202b${NO}` });
      const y = await manual([[CUP, 2]], { no: `单号 ${NO}`, amount: second });
      await merge(x, h);
      await merge(m, y);
      const r = await merge(m, x);
      return [await amount(m), (r.notes as string[]).filter((t) => t.includes("不同的金额"))];
    };
    expect(await run("2800")).toEqual([2800, []]);
    expect(await run("2900")).toEqual([null, ["之前合掉的几张填过不同的金额（2900 JPY、2800 JPY），没有替你选，在订单里补上。"]]);
  });

  it("三张分两步合、先合掉的那张的金额是信里来的：不当成人填的，照旧等信来补", async () => {
    const m = await born("确认", [[CUP, 2, 1500]], { total: 3000 });
    const h = await manual([[CUP, 2]]);
    const x = await manual([[CUP, 2]], { no: `\u202b${NO}` });
    await merge(x, m);
    expect((await merge(h, x)).filled).not.toContain("金额");
    await mail("确认", [[CUP, 2, 1500]], { total: 3300 });
    expect(await amount(h)).not.toBeNull();
  });

  it("三张一次合完：金额带过来，来信不盖掉", async () => {
    const m = await born("发货", [[CUP, 2, 1500]], { track: T1 });
    const h = await manual([[CUP, 2]], { amount: "2800" });
    const x = await manual([[CUP, 2]], { no: `\u202b${NO}` });
    await ok("POST", "/api/orders/merge", { keepId: m, dropIds: [h, x], itemsFrom: m });
    await mail("确认", [[CUP, 2, 1500]], { total: 3000 });
    expect(await amount(m)).toBe(2800);
    await healthy({ 件: 2, 占用: 140 });
  });

  it("金额是从邮件建的那张带过来的：不当成人填的，信里改了照样跟", async () => {
    const m = await born("确认", [[CUP, 2, 1500]], { total: 3000 });
    const h = await manual([[CUP, 2]]);
    await merge(h, m);
    expect(await amount(h)).toBe(3000);
    await mail("确认", [[CUP, 2, 1500]], { total: 3300 });
    expect(await amount(h)).toBe(3300);
    await healthy({ 件: 2, 占用: 165 });
  });

  it("没有确认信，合并后第二个包裹才发货，留着的是邮件建的：件数先不动，「按邮件核对」列出来，点了改成 2 件", async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    const h = await manual([[CUP, 1]], { amount: "2000" });
    await merge(m, h);
    await mail("发货", [[CUP, 1]], { track: T2, total: 1000 });
    expect((await look(m)).boxes).toEqual([T1, T2]);
    expect(await goods(m)).toEqual({ [CUP]: 1 });
    // 金额原来只是第一箱的，跟件数一起改成两箱加起来的
    expect(await fixes()).toEqual([{ id: m, lines: [[CUP, 1, 2]], amount: ["1000", "2000"] }]);
    await ok("POST", "/api/stock/mail-check", { apply: [m] });
    expect(await goods(m)).toEqual({ [CUP]: 2 });
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 2, 占用: 100 });
  });

  it("没有确认信，留着的是人录的、件数照邮件那张：第二个包裹来了，至少要在「按邮件核对」里列出来", async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1 });
    const h = await manual([[CUP, 5]], { amount: "2000" });
    await merge(h, m, m);
    expect(await goods(h)).toEqual({ [CUP]: 1 });
    await mail("发货", [[CUP, 1]], { track: T2 });
    expect((await look(h)).boxes).toEqual([T1, T2]);
    expect([await goods(h), (await fixes()).flatMap((f) => f.lines)]).toEqual([{ [CUP]: 1 }, [[CUP, 1, 2]]]);
  });

  it("件数照人录的那张、留着的是邮件建的：人填的件数，「按邮件核对」不该说它错", async () => {
    const m = await born("确认", [[CUP, 2]], { total: 2000 });
    const h = await manual([[CUP, 3]]);
    await merge(m, h, h);
    expect(await goods(m)).toEqual({ [CUP]: 3 });
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
  });
});

describe("合掉的那张点过「不用改」", () => {
  /** 确认信写 2200，登记的是 2000：人看过，说不用改 */
  const kept = async () => {
    const m = await born("确认", [[CUP, 2]], { total: 2000 });
    await mail("确认", [[CUP, 2]], { total: 2200 });
    await db.update(orders).set({ amount: "2000" }).where(eq(orders.id, m));
    await db.update(orderItems).set({ quantity: 1 }).where(eq(orderItems.orderId, m));
    await ok("POST", "/api/stock/mail-check", { keep: [m] });
    expect(await fixes()).toEqual([]);
    return m;
  };

  it("没合并时：重发的确认信不改金额", async () => {
    const m = await kept();
    await mail("确认", [[CUP, 2]], { total: 2200 });
    expect(await look(m)).toMatchObject({ goods: { [CUP]: 1 }, amount: 2000 });
  });

  it("合进人录的那张、金额和件数照它：重发的确认信也不改", async () => {
    const m = await kept();
    const h = await manual([[CUP, 3]]);
    await merge(h, m, m);
    expect(await look(h)).toMatchObject({ goods: { [CUP]: 1 }, amount: 2000 });
    await mail("确认", [[CUP, 2]], { total: 2200 });
    expect(await amount(h)).toBe(2000);
  });

  it("合进另一张邮件建的、件数照它：「按邮件核对」不再列一遍", async () => {
    const a = await born("确认", [[CUP, 2]], { total: 2000 });
    await db.update(orders).set({ orderNo: "250-9688888-1000001", mergeKey: null }).where(eq(orders.id, a));
    const m = await kept();
    await db.update(orders).set({ orderNo: `订单编号 ${NO}` }).where(eq(orders.id, a));
    await merge(a, m, m);
    expect(await goods(a)).toEqual({ [CUP]: 1 });
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
  });
});

describe("「不用改」跟着合并走", () => {
  const kept = async (paid: string | null) => {
    const m = await born("确认", [[CUP, 2]], { total: 2000 });
    await db.update(orders).set({ amount: paid }).where(eq(orders.id, m));
    await db.update(orderItems).set({ quantity: 1 }).where(eq(orderItems.orderId, m));
    await ok("POST", "/api/stock/mail-check", { keep: [m] });
    return m;
  };

  it("隔了两层也算；恢复出去以后就不算了", async () => {
    const m = await kept("2000");
    const x = await manual([[CUP, 3]]);
    const h = await manual([[CUP, 3]], { no: `\u202b${NO}` });
    // 合前两张的时候，第三张还不是这个号，金额才会一层层带过来
    await db.update(orders).set({ orderNo: "250-9688888-1000001" }).where(eq(orders.id, h));
    await merge(x, m, m);
    await db.update(orders).set({ orderNo: NO }).where(eq(orders.id, h));
    await merge(h, x, x);
    await mail("确认", [[CUP, 2]], { total: 2200 });
    expect(await look(h)).toMatchObject({ goods: { [CUP]: 1 }, amount: 2000 });
    expect(await fixes()).toEqual([]);
    await back(x);
    await drop(x);
    await mail("确认", [[CUP, 2]], { total: 2300 });
    expect(await amount(h)).toBe(2300);
  });

  it("金额空着的点过「不用改」，并进另一张也空着的：来信不自动填", async () => {
    const m = await kept(null);
    const h = await manual([[CUP, 3]]);
    await merge(h, m);
    await mail("确认", [[CUP, 2]], { total: 2200 });
    expect(await amount(h)).toBeNull();
  });

  it("金额和件数都照留着的那张：合掉的那张点过「不用改」，不管它", async () => {
    const m = await kept("2000");
    const h = await manual([[CUP, 3]], { amount: "1800" });
    await merge(h, m);
    expect(await look(h)).toMatchObject({ goods: { [CUP]: 3 }, amount: 1800 });
    expect(await fixes()).toEqual([]);
  });
});

describe("2 来信改过件数的单，合并再恢复", () => {
  const two = async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1 });
    await mail("发货", [[CUP, 1]], { track: T2 });
    expect(await goods(m)).toEqual({ [CUP]: 2 });
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.action, "order.mail_quantity"), eq(auditLogs.objectId, m)))).toHaveLength(1);
    await ok("PATCH", `/api/orders/${m}`, { amount: "2000", currency: "JPY" });
    const h = await manual([[CUP, 1]], { amount: "1500" });
    return { m, h };
  };

  it.each([["人录的留着、件数照它", "h", "h", 1, 1500], ["人录的留着、件数照邮件那张", "h", "m", 2, 1500], ["邮件的留着、件数照它", "m", "m", 2, 2000], ["邮件的留着、件数照人录的", "m", "h", 1, 2000]] as const)("%s：恢复后两张各回各的件数，库存、资金、包裹都和合并前一样", async (_, keep, from, pieces, paid) => {
    const o = await two();
    const was = await everything();
    await healthy({ 件: 3, 占用: 175 });
    const [k, d] = keep === "h" ? [o.h, o.m] : [o.m, o.h];
    await merge(k, d, o[from]);
    expect(await look(k)).toEqual({ goods: { [CUP]: pieces }, amount: paid, boxes: [T1, T2] });
    await healthy({ 件: pieces, 占用: paid * 0.05 });
    await back(d);
    expect(await everything()).toEqual(was);
    await healthy({ 件: 3, 占用: 175 });
  });

  it("来信加出来的那件已经卖了：合并、恢复都还是卖出的那一件", async () => {
    const { m, h } = await two();
    const unit = ((await ok("GET", "/api/stock?size=200")) as StockPage).units.filter((u) => u.orderId === m).at(-1)!;
    const [c] = await db.insert(salesChannels).values({ name: "DEMO 渠道", nameKey: "demo 渠道" }).returning();
    await ok("POST", "/api/sales", { unitIds: [unit.id], channelId: c!.id, price: "300" });
    const sold = async () => ((await ok("GET", "/api/stock?size=200&status=sold")) as StockPage).units.map((u) => [u.id, u.orderId]);
    expect(await sold()).toEqual([[unit.id, m]]);
    await merge(h, m, m);
    expect(await sold()).toEqual([[unit.id, h]]);
    await healthy({ 件: 1, 占用: 37.5 });
    await back(m);
    expect(await sold()).toEqual([[unit.id, m]]);
    await healthy({ 件: 2, 占用: 125 });
  });
});

describe("3 合并后点「按邮件核对」改了件数，再恢复", () => {
  /** 旧版本把件数记成 7 的那种 */
  const wrong = async () => {
    const m = await born("确认", [[CUP, 2]], { total: 2000 });
    await db.update(orderItems).set({ quantity: 7 }).where(eq(orderItems.orderId, m));
    return m;
  };

  it("件数照留着的邮件那张：改成 2 件，恢复后它还是 2 件，另一张还是人填的 3 件", async () => {
    const m = await wrong();
    const h = await manual([[CUP, 3]], { amount: "2800" });
    await merge(m, h);
    expect((await fixes()).map((f) => [f.id, f.lines])).toEqual([[m, [[CUP, 7, 2]]]]);
    await ok("POST", "/api/stock/mail-check", { apply: [m] });
    await healthy({ 件: 2, 占用: 100 });
    await back(h);
    expect([await look(m), await look(h)]).toEqual([{ goods: { [CUP]: 2 }, amount: 2000, boxes: [] }, { goods: { [CUP]: 3 }, amount: 2800, boxes: [] }]);
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 5, 占用: 240 });
  });

  // 合着时改过的件数跟着商品走，所以前一步就不该让改
  it("件数照合掉的人录那张：核对不列它，恢复后人录的那张还是人填的 3 件", async () => {
    const m = await wrong();
    const h = await manual([[CUP, 3]], { amount: "2800" });
    await merge(m, h, h);
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 3, 占用: 100 });
    await back(h);
    expect(await goods(m)).toEqual({ [CUP]: 7 });
    expect(await goods(h)).toEqual({ [CUP]: 3 });
  });

  it("核对时补上了少记的一样：恢复后留在保留的单上，合掉的那张不多不少", async () => {
    const m = await born("确认", [[CUP, 1], [LAMP, 2]], { total: 3000 });
    await db.delete(orderItems).where(and(eq(orderItems.orderId, m), eq(orderItems.name, LAMP)));
    const h = await manual([[CUP, 1]], { amount: "2800" });
    await merge(m, h);
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([[LAMP, null, 2]]);
    await ok("POST", "/api/stock/mail-check", { apply: [m] });
    await healthy({ 件: 3, 占用: 150 });
    await back(h);
    expect([await goods(m), await goods(h)]).toEqual([{ [CUP]: 1, [LAMP]: 2 }, { [CUP]: 1 }]);
    await healthy({ 件: 4, 占用: 290 });
  });
});

describe("4 恢复以后再来信", () => {
  /** 邮件的有 T1，人录的有 T2；合过又恢复 */
  const again = async (o: { other?: string } = {}) => {
    const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    const h = await manual([[o.other ?? CUP, 1]], { amount: "1500", track: T2 });
    await merge(h, m);
    await back(m);
    return { m, h };
  };

  it("按快递单号认：谁的包裹进谁；确认信不往任何一张写", async () => {
    const { m, h } = await again();
    const was = await everything();
    expect((await mail("签收", [[CUP, 1]], { track: T1 })).orderId).toBe(m);
    expect((await mail("签收", [[CUP, 1]], { track: T2 })).orderId).toBe(h);
    expect((await mail("确认", [[CUP, 2]], { total: 2000 })).action).toBe("order_known");
    expect((await everything()).orders).toEqual(was.orders);
    expect(await ids()).toEqual([h, m].sort());
    await healthy({ 件: 2, 占用: 125 });
  });

  it("新的快递单号、两张都有这样商品：进核实队列，不猜；点「关联」哪张就进哪张", async () => {
    const { m, h } = await again();
    const r = await mail("发货", [[CUP, 1]], { track: T3 });
    expect(r.action).toBe("review_enqueued");
    expect([await boxes(m), await boxes(h)]).toEqual([[T1], [T2]]);
    const [item] = await db.select().from(reviewItems);
    expect((item!.candidates as { id: string }[]).map((c) => c.id).sort()).toEqual([h, m].sort());
    await ok("POST", `/api/review-items/${item!.id}/resolve`, { action: "link_existing", targetOrderId: m });
    expect([await boxes(m), await boxes(h)]).toEqual([[T1, T3], [T2]]);
    await healthy({ 件: 2, 占用: 125 });
  });

  it("新的快递单号、商品只有一张上有：进那一张", async () => {
    const { m, h } = await again({ other: LAMP });
    expect((await mail("发货", [[LAMP, 1]], { track: T3 })).orderId).toBe(h);
    expect([await boxes(m), await boxes(h)]).toEqual([[T1], [T2, T3]]);
    await healthy({ 件: 2, 占用: 125 });
  });

  it("合着时来的信带来新包裹，再恢复：包裹留在保留的单上，那个包裹后来的信也进它", async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    const h = await manual([[CUP, 2]], { amount: "1500" });
    await merge(h, m);
    await mail("发货", [[CUP, 1]], { track: T2 });
    await back(m);
    expect([await boxes(m), await boxes(h)]).toEqual([[T1], [T2]]);
    expect((await mail("签收", [[CUP, 1]], { track: T2 })).orderId).toBe(h);
    await healthy({ 件: 3, 占用: 125 });
  });

  /** 两张都是邮件建的，各一个包裹：a 有 T1，b 有 T2 */
  const pair = async () => {
    const a = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    await db.update(orders).set({ orderNo: "250-9688888-1000001", mergeKey: null }).where(eq(orders.id, a));
    const b = await born("发货", [[CUP, 1]], { track: T2, total: 1000 });
    await db.update(orders).set({ orderNo: `订单编号 ${NO}` }).where(eq(orders.id, a));
    return { a, b };
  };
  const ownerOf = async () => (await db.select({ v: sourceRecords.processResult }).from(sourceRecords).orderBy(sourceRecords.receivedAt)).map((r) => (r.v as { orderId?: string }).orderId);

  it("合着时来的、说的是合掉那张包裹的信：恢复后「按邮件核对」不把它算在保留的单上", async () => {
    const { a, b } = await pair();
    await merge(a, b);
    expect((await mail("签收", [[CUP, 1]], { track: T2 })).orderId).toBe(a);
    await back(b);
    expect([await look(a), await look(b)].map((x) => [x.goods, x.boxes])).toEqual([[{ [CUP]: 1 }, [T1]], [{ [CUP]: 1 }, [T2]]]);
    await healthy({ 件: 2, 占用: 100 });
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
  });

  it.each(["保留的", "合掉的"])("合着时来的信，说的包裹后来删了，件数照%s：先恢复合掉的那张、再恢复包裹，信跟着回去，「按邮件核对」不让保留的单多记一件", async (from) => {
    const { a, b } = await pair();
    await merge(a, b, from === "保留的" ? a : b);
    await mail("签收", [[CUP, 1]], { track: T2 });
    const [box] = await db.select().from(packages).where(eq(packages.trackingNo, T2));
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: a, packageId: box!.id }] });
    const [t] = await db.select().from(deletedShipments).where(eq(deletedShipments.packageId, box!.id));
    await back(b);
    expect(await ownerOf()).toEqual([a, b, b]);
    expect(await fixes()).toEqual([]);
    expect(await ok("POST", "/api/trash/restore", { ids: [t!.id] })).toMatchObject({ failed: [] });
    expect([await look(a), await look(b)].map((x) => [x.goods, x.boxes])).toEqual([[{ [CUP]: 1 }, [T1]], [{ [CUP]: 1 }, [T2]]]);
    await mail("签收", [[CUP, 1]], { track: T1 });
    expect(await fixes()).toEqual([]);
    await healthy({ 件: 2, 占用: 100 });
  });

  it("合着时来的信：写着保留那张的包裹的、没写单号的，恢复后都不动", async () => {
    const { a, b } = await pair();
    await merge(a, b);
    await mail("签收", [[CUP, 1]], { track: T1 });
    await mail("签收", [[CUP, 1]]);
    await back(b);
    expect(await ownerOf()).toEqual([a, b, a, a]);
  });

  it("合着时来的确认信写的是整单：恢复后哪张都不算，「按邮件核对」不叫人把另一张的件加上；另一张删了才归剩下的", async () => {
    const { a, b } = await pair();
    await merge(a, b);
    await mail("确认", [[CUP, 2]], { total: 2000 });
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([[CUP, 1, 2]]);
    await back(b);
    expect(await ownerOf()).toEqual([a, b, undefined]);
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
    await drop(b);
    expect((await fixes()).map((f) => [f.id, f.lines])).toEqual([[a, [[CUP, 1, 2]]]]);
  });

  it("另一张是核实队列里拆分新建的、保留的是它：合着时来的确认信，恢复后归整单那张", async () => {
    const { a, b } = await pair();
    await db.update(orders).set({ orderNo: NO, accountKey: "review|split|demo0001" }).where(eq(orders.id, b));
    await db.update(orders).set({ orderNo: NO }).where(eq(orders.id, a));
    await merge(b, a);
    await mail("确认", [[CUP, 2]], { total: 2000 });
    await back(a);
    expect(await ownerOf()).toEqual([a, b, a]);
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
  });

  it.each([["没合并过", false], ["合并时来的、又恢复", true]])("同号两张时来的确认信（%s），删掉一张以后：自动改件数和「按邮件核对」都认它", async (_, merged) => {
    for (const [sure, want] of [[1, 1], [2, 2]] as const) {
      await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
      const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
      const h = await manual([[CUP, 1]]);
      if (merged) await merge(m, h);
      await mail("确认", [[CUP, sure]], { total: 1000 * sure });
      if (merged) await back(h);
      await drop(h);
      // 确认信说 1 件的，另一个快递单号是换了单号重发；说 2 件的是第二箱
      expect((await mail("发货", [[CUP, 1]], { track: T2, total: 1000 })).orderId).toBe(m);
      expect(await goods(m)).toEqual({ [CUP]: want });
      expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
    }
  });

  describe("两张是两样商品，合着时来信", () => {
    /** a 是杯子、有 T1，b 是台灯、有 T2 */
    const two = async (split: boolean, byMail: boolean) => {
      const a = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
      await db.update(orders).set({ orderNo: "250-9688888-1000001", mergeKey: null }).where(eq(orders.id, a));
      const b = byMail ? await born("发货", [[LAMP, 1]], { track: T2, total: 1000 }) : await manual([[LAMP, 1]], { track: T2 });
      await db.update(orders).set(split ? { orderNo: NO, accountKey: "review|split|demo0001", mergeKey: null } : { orderNo: `订单编号 ${NO}` }).where(eq(orders.id, b));
      await db.update(orders).set({ orderNo: NO }).where(eq(orders.id, a));
      return { a, b };
    };
    const rows = async (id: string) => (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => `${i.name}×${i.quantity}`).sort();
    const COMBOS = [false, true].flatMap((split) => [false, true].flatMap((byMail) => (["a", "b"] as const).flatMap((keep) => (["a", "b"] as const).map((from) => ({ split, byMail, keep, from })))));

    it.each(COMBOS)("各种信都来过再恢复：两张还是各自那一样，一件不多（拆分新建 $split，邮件建 $byMail，留 $keep，件数照 $from）", async ({ split, byMail, keep, from }) => {
      const x = await two(split, byMail);
      const k = x[keep];
      const d = keep === "a" ? x.b : x.a;
      await merge(k, d, x[from]);
      const was = await rows(k);
      expect(was).toEqual([`${from === "a" ? CUP : LAMP}×1`]);
      await mail("签收", [[CUP, 1]], { track: T1 });
      await mail("签收", [[LAMP, 1]], { track: T2 });
      await mail("确认", [[CUP, 1], [LAMP, 1]], { total: 2000 });
      await ok("GET", `/api/orders/${k}`); // 打开详情会从信里补全商品名
      expect(await rows(k)).toEqual(was);
      await back(d);
      expect([await rows(x.a), await rows(x.b)]).toEqual([[`${CUP}×1`], [`${LAMP}×1`]]);
      expect(((await ok("GET", "/api/stock?size=200")) as StockPage).units).toHaveLength(2);
      expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
    });

    it("合着时件数照邮件那张的：少的那样列在「按邮件核对」里", async () => {
      const { a, b } = await two(false, true);
      await merge(a, b, a);
      await mail("确认", [[CUP, 1], [LAMP, 1]], { total: 2000 });
      expect((await fixes()).flatMap((f) => f.lines)).toEqual([[LAMP, null, 1]]);
    });
  });

  it("合着时来的信、恢复后保留的单又跟着信走：同一批信不数两遍", async () => {
    const { a, b } = await pair();
    await merge(a, b);
    await mail("签收", [[CUP, 1]], { track: T2 });
    await back(b);
    expect(await ownerOf()).toEqual([a, b, b]);
    await healthy({ 件: 2, 占用: 100 });
    await drop(b);
    expect((await mail("发货", [[CUP, 1]], { track: T3, total: 1000 })).orderId).toBe(a);
    expect(await look(a)).toMatchObject({ goods: { [CUP]: 2 }, boxes: [T1, T3] });
    expect((await fixes()).flatMap((f) => f.lines)).toEqual([]);
    expect(((await ok("GET", "/api/stock?size=200")) as StockPage).units).toHaveLength(2);
  });

  it("合并前的信，合着时又添了记号（转运费点过「不用记」）：恢复后照样跟着包裹回去，记号留着", async () => {
    const { a, b } = await pair();
    const id = await bill(T2, 85);
    await db.update(sourceRecords).set({ processResult: { action: "order_updated", orderId: b } }).where(eq(sourceRecords.id, id));
    await merge(a, b);
    await ok("POST", "/api/tidy/forwarder-fees", { skip: [id] });
    await back(b);
    expect(await ownerOf()).toEqual([a, b, b]);
    await bill(T2, 85, "货物已发出");
    expect(await bills()).toEqual([]);
  });

  it("并进来两张、先后恢复：合着时来的信各回各家", async () => {
    const { a, b } = await pair();
    const c = await manual([[CUP, 1]], { track: T3 });
    await merge(a, b);
    await mail("签收", [[CUP, 1]], { track: T2 });
    await merge(a, c);
    await mail("签收", [[CUP, 1]], { track: T3 });
    await mail("签收", [[CUP, 1]], { track: T2 });
    await back(b);
    expect(await ownerOf()).toEqual([a, b, b, a, b]);
    await back(c);
    expect(await ownerOf()).toEqual([a, b, b, c, b]);
    await healthy({ 件: 3, 占用: 100, 没成本: 1 });
  });

  it("恢复后把那张又删了、只剩一张：来信进剩下的那张，件数照样跟着信走，和没合并过一样", async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    const h = await manual([[CUP, 1]]);
    await merge(m, h);
    await back(h);
    await drop(h);
    expect((await mail("发货", [[CUP, 1]], { track: T2, total: 1000 })).orderId).toBe(m);
    expect(await look(m)).toMatchObject({ goods: { [CUP]: 2 }, boxes: [T1, T2] });
  });
});

describe("4 恢复以后再来信：以后的信和没合并过一样", () => {
  it("金额曾经从合掉的那张带过来、恢复时退掉了：以后的确认信改了实付，照样跟", async () => {
    const run = async (twice: boolean) => {
      await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
      const m = await born("发货", [[CUP, 1]], { track: T1 });
      if (twice) {
        const h = await manual([[CUP, 1]], { amount: "2800" });
        await merge(m, h);
        await back(h);
        await drop(h);
        expect(await amount(m)).toBeNull();
      }
      const seen: (number | null)[] = [];
      for (const total of [1000, 1100]) {
        await mail("确认", [[CUP, 1]], { total });
        seen.push(await amount(m));
      }
      return seen;
    };
    const plain = await run(false);
    expect(plain).toEqual([1000, 1100]);
    expect(await run(true)).toEqual(plain);
  });
});

describe("5 转运费记在合掉那张的包裹上", () => {
  const both = async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    const id = await bill(T1, 85);
    return { m, id };
  };

  it("记过的：合并、恢复以后，同一封信、同一笔的另一封信都不再列；费用一直在，不多不少", async () => {
    const { m, id } = await both();
    await ok("POST", "/api/tidy/forwarder-fees", { apply: [id] });
    const h = await manual([[CUP, 1]], { track: T1 });
    await merge(h, m);
    expect(await boxes(h)).toEqual([T1]);
    await bill(T1, 85, "货物已发出");
    expect(await bills()).toEqual([]);
    await healthy({ 件: 1, 占用: 135 });
    await back(m);
    expect(await bills()).toEqual([]);
    expect(await db.select().from(costEntries)).toHaveLength(1);
    await healthy({ 件: 2, 占用: 135, 没成本: 1 });
  });

  it("点过「不用记」的：合并以后，同一笔的另一封信不再冒出来", async () => {
    const { m, id } = await both();
    await ok("POST", "/api/tidy/forwarder-fees", { skip: [id] });
    await bill(T1, 85, "货物已发出");
    expect(await bills(), "合并前就不列").toEqual([]);
    const h = await manual([[CUP, 1]], { track: T1 });
    await merge(h, m);
    expect(await bills()).toEqual([]);
  });

  it("记过以后把费用改成实际付的 80：合并以后，同一笔的另一封信不再冒出来", async () => {
    const { m, id } = await both();
    await ok("POST", "/api/tidy/forwarder-fees", { apply: [id] });
    await db.update(costEntries).set({ amount: "80" });
    await bill(T1, 85, "货物已发出");
    expect(await bills(), "合并前就不列").toEqual([]);
    await merge(await manual([[CUP, 1]], { track: T1 }), m);
    expect(await bills()).toEqual([]);
  });

  it("合着时点的「不用记」：恢复以后，同一笔的另一封信也不冒出来", async () => {
    const { m, id } = await both();
    const h = await manual([[CUP, 1]], { track: T1 });
    await merge(h, m);
    await ok("POST", "/api/tidy/forwarder-fees", { skip: [id] });
    await bill(T1, 85, "货物已发出");
    expect(await bills()).toEqual([]);
    await back(m);
    expect(await bills()).toEqual([]);
  });

  it("两张各有一个同单号的包裹时还不能记，合并成一个以后能记，记一次就好；恢复后费用还在", async () => {
    const { m, id } = await both();
    const h = await manual([[CUP, 1]], { amount: "2000", track: T1 });
    const reasons = async () => ((await ok("GET", "/api/tidy/forwarder-fees")).items as ForwarderFee[]).map((f) => [f.mailId, f.reason === null]);
    expect(await reasons()).toEqual([[id, false]]);
    await merge(h, m);
    expect(await reasons()).toEqual([[id, true]]);
    await ok("POST", "/api/tidy/forwarder-fees", { apply: [id] });
    expect(await bills()).toEqual([]);
    await healthy({ 件: 1, 占用: 185 });
    await back(m);
    expect(await bills()).toEqual([]);
    await healthy({ 件: 2, 占用: 235 });
  });

  it("一封信说两个包裹、点过「不用记」：两个都换了编号，同一笔的另一封信也不冒出来", async () => {
    const m = await born("发货", [[CUP, 1]], { track: T1, total: 1000 });
    await mail("发货", [[CUP, 1]], { track: T2, total: 1000 });
    const two = `${T1}\n运单号 ${T2}`;
    await ok("POST", "/api/tidy/forwarder-fees", { skip: [await bill(two, 85)] });
    await bill(two, 85, "货物已发出");
    expect(await bills(), "合并前就不列").toEqual([]);
    const h = await manual([[CUP, 1]], { track: T1 });
    await ok("POST", `/api/orders/${h}/packages`, { carrier: "京东", trackingNo: T2, stage: "in_transit" });
    await merge(h, m);
    expect(await bills()).toEqual([]);
    const keys = (await db.select({ v: sourceRecords.processResult }).from(sourceRecords)).flatMap((r) => (r.v as { forwarderFee?: { key: string } }).forwarderFee?.key ?? []);
    const now = (await db.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, h))).map((l) => l.id).sort();
    expect(keys).toEqual([`${now.join(",")}|85|CNY`]);
  });

  it("合掉那张的包裹在箱子里、费用记在箱子上：合并、恢复都照旧摊到件上", async () => {
    const { m, id } = await both();
    const [l] = await db.select().from(orderPackages).where(eq(orderPackages.orderId, m));
    await db.execute(sql`with b as (insert into consolidations (status) values ('packed') returning id) insert into consolidation_packages (consolidation_id, package_id, role) select id, ${l!.packageId}, 'inbound' from b`);
    await ok("POST", "/api/tidy/forwarder-fees", { apply: [id] });
    await healthy({ 件: 1, 占用: 135 });
    const h = await manual([[CUP, 1]], { track: T1 });
    await merge(h, m);
    await bill(T1, 85, "货物已发出");
    expect(await bills()).toEqual([]);
    await healthy({ 件: 1, 占用: 135 });
    await back(m);
    await healthy({ 件: 2, 占用: 135, 没成本: 1 });
  });
});

/**
 * 旧版本把同一样商品从信里读出来几遍，一张单里有同名、没标价的两行。库存只算一份、按多的那行（shared/domain/stock.ts 的 foldRepeats），
 * 件都在其中一行下面。合并、恢复、来信、核对、改名，都不能让它变成两样各算一份。
 */
describe("7 同一样商品记成了两行", () => {
  /** 把一张单改成两行：有库存的那行 `stocked` 件，另一行 `other` 件，编号排在它前面或后面。 */
  async function twoRows(orderId: string, stocked: number, other: number, at: "前" | "后", name = CUP) {
    await ok("GET", "/api/stock?size=1");
    const [row] = await db.update(orderItems).set({ name, quantity: stocked, unitPrice: null }).where(eq(orderItems.orderId, orderId)).returning();
    const tail = String(++n).padStart(12, "0");
    await db.insert(orderItems).values({ id: at === "前" ? `00000000-0000-4000-8000-${tail}` : `ffffffff-ffff-4fff-bfff-${tail}`, orderId, name, quantity: other });
    await ok("GET", "/api/stock?size=1");
    return row!.id;
  }
  /** 每张单在库的件、多出来的件；总占用。 */
  async function stock() {
    const page = (await ok("GET", "/api/stock?size=200")) as StockPage;
    const list = await rowsOf<{ id: string; n: number; extra: number }>("select o.id, count(u.id) filter (where not u.surplus)::int as n, count(u.id) filter (where u.surplus)::int as extra from orders o left join order_items i on i.order_id = o.id left join stock_units u on u.order_item_id = i.id group by o.id");
    expect(await reconcileStock(db), "再对一次账还有变化").toBeFalsy();
    expect(await orphans(), "找不到主人的行").toEqual([]);
    return { ...Object.fromEntries(list.map((r) => [r.id, r.extra ? `${r.n} 件，多出 ${r.extra}` : r.n])), 占用: Number(page.capital!.total) };
  }
  const unitsOf = async (orderId: string) => (await rowsOf<{ id: string }>(`select u.id from stock_units u join order_items i on i.id = u.order_item_id where i.order_id = '${orderId}' and u.sale_state = 'unlisted' order by u.seq`)).map((u) => u.id);
  async function sell(orderId: string, count: number) {
    const [ch] = await db.insert(salesChannels).values({ name: "DEMO 重复行", nameKey: "demo 重复行" }).onConflictDoUpdate({ target: salesChannels.nameKey, set: { name: "DEMO 重复行" } }).returning();
    for (const id of (await unitsOf(orderId)).slice(0, count)) await ok("POST", "/api/sales", { unitIds: [id], channelId: ch!.id, price: "300" });
  }
  const rows = async (id: string) => (await db.select().from(orderItems).where(eq(orderItems.orderId, id)).orderBy(orderItems.id)).map((i) => [i.name, i.quantity, i.unitPrice == null ? null : Number(i.unitPrice)]);

  describe.each(["前", "后"] as const)("另一行排在有库存的%s面", (at) => {
    it("合进来的那张有标价：标价补给有库存的那行，还是 7 件；恢复后和原来一样", async () => {
      const m = await born("确认", [[CUP, 7, 1000]], { total: 7000 });
      const h = await manual([[CUP, 7]], { amount: "7000" });
      await twoRows(h, 4, 7, at);
      await sell(h, 2);
      const was = [await stock(), await rows(h), await rows(m)];
      await merge(h, m);
      expect(await stock()).toEqual({ [h]: 7, 占用: 250 });
      await back(m);
      expect([await stock(), await rows(h), await rows(m)]).toEqual(was);
    });

    it("两张都卖过：卖过的件搬到有库存的那行，没有多出来的件；恢复后和原来一样", async () => {
      const h = await manual([[CUP, 7]], { amount: "7000" });
      await twoRows(h, 4, 7, at);
      const m = await manual([[CUP, 7]], { amount: "7000", no: `\u202b${NO}` });
      await sell(h, 2);
      await sell(m, 3);
      const was = [await stock(), await rows(h), await rows(m)];
      await merge(h, m);
      expect((await stock())[h]).toBe(7);
      await back(m);
      expect([await stock(), await rows(h), await rows(m)]).toEqual(was);
    });

    it("只有合掉的那张卖过 6 件，留的那张有库存的一行写着 4 件：实际有 7 件，放得下", async () => {
      const h = await manual([[CUP, 7]], { amount: "7000" });
      await twoRows(h, 4, 7, at);
      const m = await manual([[CUP, 6]], { amount: "7000", no: `\u202b${NO}` });
      await sell(m, 6);
      const r = await merge(h, m);
      expect(r.notes).toEqual([]);
      expect((await stock())[h]).toBe(7);
    });

    it("合并后再核对：一行补了标价，两行还是当一行列、一起改，库存跟着变；恢复后各归各的", async () => {
      const h = await born("确认", [[CUP, 1, 1500]], { total: 1500 });
      await twoRows(h, 4, 7, at);
      const m = await manual([[CUP, 1]], { amount: "1500", no: `订单编号 ${NO}` });
      await db.update(orderItems).set({ unitPrice: "1500" }).where(eq(orderItems.orderId, m));
      await merge(h, m);
      expect((await stock())[h]).toBe(7);
      expect((await fixes()).map((f) => f.lines)).toEqual([[[CUP, 7, 1]]]);
      await ok("POST", "/api/stock/mail-check", { apply: [h] });
      expect(await stock()).toEqual({ [h]: 1, 占用: 75 });
      expect(await fixes()).toEqual([]);
      await back(m);
      expect(await stock()).toEqual({ [h]: 1, [m]: 1, 占用: 150 });
      expect(await fixes()).toEqual([]);
    });

    it.each([["照留下的那张", false], ["照合掉的那张", true]] as const)("核对改完再合并，件数%s：还是 1 件；恢复后和合并前一样", async (_, theirs) => {
      const m = await born("确认", [[CUP, 1, 1500]], { total: 1500 });
      await twoRows(m, 4, 7, at);
      await ok("POST", "/api/stock/mail-check", { apply: [m] });
      const h = await manual([[CUP, 1]], { amount: "1500" });
      const was = [await stock(), await rows(h), await rows(m)];
      await merge(h, m, theirs ? m : h);
      expect(await stock()).toEqual({ [h]: 1, 占用: 75 });
      expect(await fixes()).toEqual([]);
      await back(m);
      expect([await stock(), await rows(h), await rows(m)]).toEqual(was);
      expect(await fixes()).toEqual([]);
    });

    it.each([["照留下的那张", false], ["照合掉的那张", true]] as const)("两张各有两行，件数%s：合完、恢复、核对，库存都只算一份", async (_, theirs) => {
      const m = await born("确认", [[CUP, 1, 1500]], { total: 1500 });
      await twoRows(m, 3, 5, at);
      const h = await manual([[CUP, 7]], { amount: "7000" });
      await twoRows(h, 4, 7, at);
      await sell(m, 1);
      const was = [await stock(), await rows(h), await rows(m)];
      expect(was[0]).toMatchObject({ [h]: 7, [m]: 5 });
      await merge(h, m, theirs ? m : h);
      expect((await stock())[h]).toBe(theirs ? 5 : 7);
      expect((await fixes()).map((f) => f.lines), "件数照自己填的那张时不查件数").toEqual(theirs ? [[[CUP, 5, 1]]] : []);
      await back(m);
      expect([await stock(), await rows(h), await rows(m)]).toEqual(was);
      expect((await fixes()).map((f) => [f.id, f.lines])).toEqual([[m, [[CUP, 5, 1]]]]);
      await ok("POST", "/api/stock/mail-check", { apply: [m] });
      expect(await stock()).toMatchObject({ [h]: 7, [m]: 1 });
    });

    it("留下的那张锁了商品名、件数照合掉的那张：两行一起改名", async () => {
      const m = await born("确认", [[CUP, 1, 1500]], { total: 1500 });
      await twoRows(m, 4, 7, at);
      const h = await manual([[CUP, 1]], { amount: "1500" });
      await ok("PATCH", `/api/orders/${h}`, { itemName: "DEMO 我起的名字" });
      const was = [await stock(), await rows(h), await rows(m)];
      await merge(h, m, m);
      expect((await stock())[h]).toBe(7);
      expect((await rows(h)).map((r) => r[0])).toEqual(["DEMO 我起的名字", "DEMO 我起的名字"]);
      await back(m);
      expect([await stock(), await rows(h), await rows(m)]).toEqual(was);
    });

    it("两张都只有一样、名字写得不一样，其中一张记成了两行：照样当同一样", async () => {
      const h = await manual([[CUP, 7]], { amount: "7000" });
      await twoRows(h, 4, 7, at);
      const m = await manual([["DEMO 水杯", 7]], { amount: "7000", no: `\u202b${NO}` });
      await sell(h, 1);
      await sell(m, 1);
      const was = await stock();
      expect(was).toMatchObject({ [h]: 7, [m]: 7 });
      await merge(h, m);
      expect((await stock())[h]).toBe(7);
      await back(m);
      expect(await stock()).toEqual(was);
    });

    it("又来一封列了标价的信：标价给有库存的那行，库存不变", async () => {
      const h = await born("确认", [[CUP, 1, 1500]], { total: 1500 });
      await twoRows(h, 7, 1, at);
      await sell(h, 2);
      await mail("发货", [[CUP, 1, 1500]], { track: T1 });
      expect(await stock(), "卖过的两件没有变成多出来的").toMatchObject({ [h]: 7 });
      expect((await fixes()).map((f) => f.lines)).toEqual([[[CUP, 7, 1]]]);
    });

    it("在页面上改名：两行一起改，库存不变", async () => {
      const h = await manual([[CUP, 7]], { amount: "7000" });
      await twoRows(h, 4, 7, at);
      await ok("PATCH", `/api/orders/${h}`, { itemName: "DEMO 我起的名字" });
      expect((await stock())[h]).toBe(7);
    });

    it("信里的商品名更全：打开详情时两行一起改名，库存不变", async () => {
      const short = "DEMO 保温杯";
      const h = await born("确认", [[CUP, 1, 1500]], { total: 1500 });
      await db.update(orders).set({ notes: null }).where(eq(orders.id, h));
      await twoRows(h, 4, 7, at, short);
      await sell(h, 2);
      await ok("GET", `/api/orders/${h}`);
      expect((await rows(h)).map((r) => r[0])).toEqual([CUP, CUP]);
      expect((await stock())[h]).toBe(7);
    });
  });
});
