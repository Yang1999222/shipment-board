/** v3.7 重复的订单：找出来、合成一张、从最近删除恢复。数据全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  auditLogs, categories, consolidationPackages, consolidations, costEntries, events, importBatches, importBatchItems, mediaImages, notionMirrors, orderCategories, orderItemAllocations, orderItems, orderPackages, orders, orderTags, packageForwarding, packages, reviewItems, saleLines, salesChannels, sourceRecords, stockUnits, tags, tasks,
} from "../../server/db/schema.ts";
import { LOCAL_IDENTITY, runAs, type Identity } from "../../server/identity.ts";
import { duplicateGroups } from "../../server/services/orders/duplicates.ts";
import { listMatchCandidates } from "../../server/services/orders/queries.ts";
import { createOrder } from "../../server/services/orders/writes.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { decideMatch } from "../../src/domain/match.ts";
import type { DuplicateGroup, MergeOrdersResult } from "../../shared/contracts/duplicates.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  minute = 0;
}, 60_000);
afterEach(() => client.close());

const NO = "250-9300001-1000001";
const CUP = "DEMO 保温杯 480ml";
let minute = 0;
type Seed = { no?: string; by?: string; platform?: string; items?: { name: string; quantity: number; unitPrice?: string; sku?: string }[]; tracking?: string | null; stage?: string; set?: Partial<typeof orders.$inferInsert> };
/** 直接写库：旧版本就是这样留下重复的 */
async function order(o: Seed = {}) {
  const orderNo = o.no ?? NO;
  const platform = o.platform ?? "Amazon.co.jp";
  const createdAt = new Date(Date.UTC(2026, 11, 1, 2, minute++));
  const [row] = await db.insert(orders).values({ platform, orderNo, mergeKey: `${platform}｜${orderNo}`, status: "运输中", createdAt, currency: "CNY", ...o.set }).returning();
  const items = await db.insert(orderItems).values((o.items ?? [{ name: CUP, quantity: 1 }]).map((i) => ({ orderId: row!.id, ...i }))).returning();
  await db.insert(auditLogs).values({ actor: o.by ?? "user", action: "order.create", objectType: "order", objectId: row!.id, summary: "建单" });
  let packageId = "";
  if (o.tracking !== undefined) {
    const [p] = await db.insert(packages).values({ carrier: "DHL", trackingNo: o.tracking, stage: o.stage ?? "in_transit" }).returning();
    packageId = p!.id;
    await db.insert(orderPackages).values({ orderId: row!.id, packageId });
  }
  return { id: row!.id, items, packageId };
}
const manual = (o: Seed = {}) => order({ no: `订单编号 ${NO}`, set: { amount: "100" }, ...o });
const byMail = (o: Seed = {}) => order({ by: "mail_job", items: [{ name: CUP, quantity: 7 }], ...o });
const groups = async () => (await call(db, "GET", "/api/orders/duplicates")).json.groups as DuplicateGroup[];
const merge = (body: object) => call(db, "POST", "/api/orders/merge", body);
const merged = async (body: object) => {
  const r = await merge(body);
  expect(r.status, r.text).toBe(200);
  return r.json as MergeOrdersResult;
};
const one = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0];
const unitsOf = (orderId: string) => db.select({ id: stockUnits.id, itemId: stockUnits.orderItemId, seq: stockUnits.seq, state: stockUnits.saleState, surplus: stockUnits.surplus }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, orderId)).orderBy(stockUnits.seq);
const channel = async () => (await db.insert(salesChannels).values({ name: `DEMO 渠道 ${++minute}`, nameKey: `demo 渠道 ${minute}` }).returning())[0]!.id;
const sell = async (unitIds: string[]) => {
  const r = await call(db, "POST", "/api/sales", { unitIds, channelId: await channel(), price: "300" });
  expect(r.status, r.text).toBe(200);
  return r.json.sale.id as string;
};
const restore = async (orderId: string) => {
  const items = (await call(db, "GET", "/api/trash")).json.items as { id: string; orderId: string }[];
  return call(db, "POST", "/api/trash/restore", { ids: items.filter((i) => i.orderId === orderId).map((i) => i.id) });
};

/** order_list_changes 是清单缓存用的改动流水，只增不减 */
const SKIP = new Set(["order_list_changes", "audit_logs", "stock_settings", "app_settings", "__drizzle_migrations", "schema_migrations"]);
/** 全库每张表的内容；改动时间、版本号、排队状态这类跟着动的列不比。 */
async function dump(skip = SKIP) {
  const names = ((await db.execute(sql`select tablename as t from pg_tables where schemaname = 'public'`)) as unknown as { rows: { t: string }[] }).rows.map((r) => r.t).filter((t) => !skip.has(t)).sort();
  const out: Record<string, string[]> = {};
  for (const t of names) {
    const rows = ((await db.execute(sql.raw(`select to_jsonb(x) - 'updated_at' - 'row_version' - 'target_version' - 'created_by' as j from "${t}" x`))) as unknown as { rows: { j: unknown }[] }).rows;
    if (rows.length) out[t] = rows.map((r) => JSON.stringify(r.j)).sort();
  }
  return out;
}

describe("找重复的订单", () => {
  it("同一个号的归一组：来源、件数、金额、包裹、默认留人录的；带 -1 的、别的平台的不算", async () => {
    const m = await byMail({ tracking: "JD9300000001" });
    const h = await manual({ items: [{ name: CUP, quantity: 1 }, { name: "DEMO 杯刷", quantity: 2 }] });
    await order({ no: `${NO}-1` });
    await order({ platform: "Demo Shop", no: "DEMO-930000" });
    await order({ platform: "Other Shop", no: "DEMO-930000" });
    const list = await groups();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ orderNo: NO, orders: [
      { id: h.id, source: "manual", quantity: 3, amount: "100.0000", currency: "CNY", packages: 0, traded: 0, recommended: true, createdDay: "2026-12-01" },
      { id: m.id, source: "mail", quantity: 7, amount: null, packages: 1, recommended: false, name: CUP },
    ] });
  });

  it("两张都是人录的留更早的；已取消的不推荐；有件卖过会写出来", async () => {
    const a = await manual({ set: { amount: "100", status: "已取消" } });
    const b = await order();
    const c = await order({ no: `\u202b${NO}` });
    await ensureStock(db);
    await sell([(await unitsOf(c.id))[0]!.id]);
    const [g] = await groups();
    expect(g!.orders.map((o) => [o.id, o.recommended, o.traded])).toEqual([[b.id, true, 0], [c.id, false, 1], [a.id, false, 0]]);
  });

  /** 两张手录的是一个订单买的两样东西，都签收了；第三张是邮件建的，没包裹没金额，件数记错 */
  const bought = async () => {
    const cup = await manual({ tracking: "JD9300000101", stage: "delivered", items: [{ name: "DEMO 保温杯", quantity: 1 }], set: { amount: "100", status: "已签收" } });
    const lamp = await order({ no: `\u202b${NO}`, tracking: "JD9300000102", stage: "delivered", items: [{ name: "DEMO 折叠台灯", quantity: 1 }], set: { amount: "260", status: "已签收" } });
    const mail = await byMail({ items: [{ name: "DEMO Thermobecher und Tischlampe", quantity: 7 }], set: { status: "待发货" } });
    await ensureStock(db);
    return { cup, lamp, mail };
  };

  it("一个订单买了两样、手动分开录的：默认两张都留，只合邮件那张；合完两张原样，不再列出来；邮件那张恢复后又列出来", async () => {
    const { cup, lamp, mail } = await bought();
    const [g] = await groups();
    expect(g!.orders.map((o) => [o.id, o.recommended, o.separate, o.trackingNos])).toEqual([[cup.id, true, false, ["JD9300000101"]], [lamp.id, false, true, ["JD9300000102"]], [mail.id, false, false, []]]);
    const before = await dump();
    const r = await merged({ keepId: cup.id, dropIds: [mail.id], separateIds: [lamp.id] });
    expect(r.notes).toEqual([]);
    const after = await dump();
    for (const t of ["order_packages", "packages", "stock_units", "order_items"]) expect(after[t], t).toEqual(before[t]!.filter((x) => !x.includes(mail.id) && !x.includes(mail.items[0]!.id)));
    expect(await one(cup.id)).toMatchObject({ amount: "100.0000", status: "已签收" });
    expect(await one(lamp.id)).toMatchObject({ amount: "260.0000", status: "已签收" });
    expect(await groups()).toEqual([]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "order.not_duplicate"))).toMatchObject([{ diff: { orderIds: [cup.id, lamp.id].sort() } }]);
    expect((await restore(mail.id)).json.failed).toEqual([]);
    expect((await groups())[0]!.orders).toHaveLength(3);
    const back = await dump();
    for (const t of ["orders", "order_items", "order_packages", "packages"]) expect(back[t], t).toEqual(before[t]);
  });

  it("分开留着的单刚被删了、又在合掉的里：不合，什么都不动", async () => {
    const { cup, lamp, mail } = await bought();
    expect((await merge({ keepId: cup.id, dropIds: [mail.id], separateIds: [mail.id] })).status).toBe(400);
    expect((await merge({ keepId: cup.id, dropIds: [mail.id], separateIds: ["x"] })).status).toBe(400);
    await db.delete(orders).where(eq(orders.id, lamp.id));
    expect((await merge({ keepId: cup.id, dropIds: [mail.id], separateIds: [lamp.id] })).status).toBe(409);
    expect(await one(mail.id)).toBeTruthy();
  });

  it("非要把像是两样东西的合掉：合，但写明合掉的是哪件商品", async () => {
    const { cup, lamp } = await bought();
    const r = await merged({ keepId: cup.id, dropIds: [lamp.id] });
    expect(r.notes.join()).toContain("DEMO 折叠台灯");
    expect(r.notes.join()).toContain("最近删除");
  });

  it("分开留着以后再来信：单号对得上两张时进核实队列，不会新建第三张", async () => {
    const { cup, lamp, mail } = await bought();
    await merged({ keepId: cup.id, dropIds: [mail.id], separateIds: [lamp.id] });
    const decide = async () => decideMatch({ platform: "Amazon.co.jp", orderNo: NO, existing: await listMatchCandidates(db) });
    // 合并后保留的那张单号写法是干净的，合并键正好对上，认到它
    expect(await decide()).toMatchObject({ result: "update", targetId: cup.id });
    await db.update(orders).set({ mergeKey: null }).where(eq(orders.id, cup.id));
    expect(await decide()).toMatchObject({ result: "review", reason: "ambiguous_duplicates" });
    expect(await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO })).toMatchObject({ conflict: expect.any(String) });
    expect(await db.select().from(orders)).toHaveLength(2);
  });

  it("邮件那张带着另一张的包裹：包裹归回原主，整单金额不补给其中一张；恢复后原样", async () => {
    const cup = await order({ no: `\u202b${NO}`, tracking: null, items: [{ name: "DEMO 保温杯", quantity: 1 }] });
    const lamp = await manual({ tracking: "JD9300000102", items: [{ name: "DEMO 折叠台灯", quantity: 1 }] });
    const mail = await byMail({ tracking: "JD9300000102", items: [{ name: "DEMO 保温杯", quantity: 1 }, { name: "DEMO 折叠台灯", quantity: 1 }], set: { amount: "360", pointsUsed: 30 } });
    await db.insert(events).values({ objectType: "package", objectId: mail.packageId, occurredAt: new Date("2026-12-02T00:00:00Z"), summary: "到仓", fingerprint: "s1" });
    await ensureStock(db);
    const before = await dump();
    const r = await merged({ keepId: cup.id, dropIds: [mail.id], separateIds: [lamp.id] });
    expect(r.differs).toContainEqual({ field: "金额", kept: "没填", dropped: "360 CNY" });
    expect(r.notes).toEqual([]);
    expect(await one(cup.id)).toMatchObject({ amount: null, pointsUsed: null });
    expect((await db.select().from(orderPackages).where(eq(orderPackages.orderId, cup.id))).map((l) => l.packageId)).toEqual([cup.packageId]);
    expect(await db.select().from(events)).toMatchObject([{ objectId: lamp.packageId }]);
    expect((await restore(mail.id)).json.failed).toEqual([]);
    await ensureStock(db);
    const after = await dump();
    for (const t of ["orders", "order_items", "order_packages", "events", "order_item_allocations"]) expect(after[t], t).toEqual(before[t]);
  });

  it("拿不准的不算分开：名字像、没写商品、一边没单号金额又一样，都默认合掉", async () => {
    const a = await manual({ tracking: "JD9300000201", items: [{ name: "DEMO 不锈钢保温杯 480ml", quantity: 1 }] });
    const b = await order({ no: `\u202b${NO}`, tracking: "JD9300000202", items: [{ name: "DEMO 折叠台灯", quantity: 1 }], set: { amount: "100" } });
    const apart = async () => (await groups())[0]!.orders.map((o) => o.separate);
    expect(await apart()).toEqual([false, true]);
    await db.delete(orderPackages).where(eq(orderPackages.orderId, b.id));
    expect(await apart()).toEqual([false, false]);
    await db.update(orders).set({ amount: "180" }).where(eq(orders.id, b.id));
    expect(await apart()).toEqual([false, true]);
    await db.update(orderItems).set({ name: "DEMO 保温杯（黑）" }).where(eq(orderItems.orderId, b.id));
    expect(await apart()).toEqual([false, false]);
    await db.delete(orderItems).where(eq(orderItems.orderId, b.id));
    expect(await apart()).toEqual([false, false]);
    void a;
  });

  it("两张都手录、商品名和运单号都一样：默认合掉", async () => {
    const a = await manual({ tracking: "JD9300000201" });
    const b = await order({ no: `\u202b${NO}`, tracking: "JD-9300000201", set: { amount: "120" } });
    expect((await groups())[0]!.orders.map((o) => [o.id, o.recommended, o.separate])).toEqual([[a.id, true, false], [b.id, false, false]]);
  });

  it("「不是重复的」：不再列；同一个号又多一张时再列出来", async () => {
    const a = await manual();
    const b = await byMail();
    const keep = (ids: string[]) => call(db, "POST", "/api/orders/duplicates/keep", { orderIds: ids });
    expect((await keep([a.id])).status).toBe(409);
    expect((await keep([a.id, b.id])).json).toMatchObject({ ok: true, changed: 2 });
    expect(await groups()).toEqual([]);
    await order({ no: `\u202b${NO}` });
    expect((await groups())[0]!.orders).toHaveLength(3);
  });

  it("帮手：三个接口都是 403，什么也没动；就算拿到结果也没有金额", async () => {
    const a = await manual();
    const b = await byMail();
    const before = await dump();
    const helper: Identity = { ...LOCAL_IDENTITY, role: "helper" as Identity["role"] };
    await runAs(helper, async () => {
      expect((await call(db, "GET", "/api/orders/duplicates")).status).toBe(403);
      expect((await call(db, "POST", "/api/orders/duplicates/keep", { orderIds: [a.id, b.id] })).status).toBe(403);
      expect((await merge({ keepId: a.id, dropIds: [b.id] })).status).toBe(403);
      expect((await duplicateGroups(db))[0]!.orders.map((o) => [o.amount, o.currency])).toEqual([[null, null], [null, null]]);
    });
    expect(await dump()).toEqual(before);
    expect((await groups())[0]!.orders[0]!.amount).toBe("100.0000");
  });
});

/** 被合掉的那张上每一类数据都有 */
async function full() {
  const h = await manual({ tracking: null, set: { amount: "100", notes: "送朋友", fieldLocks: { notes: { locked: true } } as never } });
  const m = await byMail({ tracking: "JD9300000001", set: { orderedAt: new Date("2026-11-30T03:00:00Z"), expectedDeliveryDate: "2026-12-20", notes: CUP, remark: "门口放", accountKey: "review|confirm_create|demo" } });
  const now = new Date("2026-12-05T03:00:00Z");
  await db.insert(events).values([
    { objectType: "package", objectId: m.packageId, occurredAt: now, summary: "已揽收", fingerprint: "p1" },
    { objectType: "order", objectId: m.id, occurredAt: now, summary: "下单", fingerprint: "o1" },
    { objectType: "order", objectId: h.id, occurredAt: now, summary: "下单", fingerprint: "o1" },
    { objectType: "order", objectId: m.id, occurredAt: now, summary: "发货", fingerprint: "o2" },
  ]);
  await db.insert(tasks).values([{ type: "follow_up", title: "催发货", objectType: "order", objectId: m.id }, { type: "follow_up", title: "查件", objectType: "package", objectId: m.packageId }]);
  const [t1, t2] = await db.insert(tags).values([{ name: "DEMO 甲", nameKey: "demo 甲" }, { name: "DEMO 乙", nameKey: "demo 乙" }]).returning();
  await db.insert(orderTags).values([{ orderId: h.id, tagId: t1!.id }, { orderId: m.id, tagId: t1!.id }, { orderId: m.id, tagId: t2!.id }]);
  const [cat] = await db.insert(categories).values({ name: "DEMO 杯具", nameKey: "demo 杯具" }).returning();
  await db.insert(orderCategories).values({ orderId: m.id, categoryId: cat!.id, source: "auto" });
  const pic = { kind: "product", isMain: true, mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") };
  await db.insert(mediaImages).values([{ orderId: h.id, ...pic }, { orderId: m.id, ...pic }, { orderId: m.id, orderItemId: m.items[0]!.id, ...pic, isMain: false }]);
  await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: m.packageId, amount: "20", currency: "CNY", paidAt: now });
  await db.insert(packageForwarding).values({ packageId: m.packageId, forwarder: "myus", warehouse: "美国仓" });
  await db.insert(orderItemAllocations).values({ orderItemId: m.items[0]!.id, packageId: m.packageId, quantity: 7 });
  await db.insert(notionMirrors).values({ orderId: m.id, notionPageId: "demo-page", status: "synced" });
  const mail = (n: string, processResult: object) => ({ source: "qq_mail", externalId: n, receivedAt: now, dedupeKey: n, processResult });
  await db.insert(sourceRecords).values([mail("a", { action: "order_created", orderId: m.id, packageId: m.packageId }), mail("b", { arrivalOrderId: m.id }), mail("c", { action: "linked", linkedOrderIds: [h.id, m.id] })]);
  await db.insert(reviewItems).values([
    { reason: "ambiguous_duplicates", candidates: [{ id: h.id, orderNo: NO }, { id: m.id, orderNo: NO }] },
    { reason: "missing_keys", status: "resolved", resolution: { action: "link_existing", targetOrderId: m.id, sideEffect: { orderId: m.id, packageId: m.packageId } } },
  ]);
  const [batch] = await db.insert(importBatches).values({ sourceKind: "demo", inputDigest: "x", ledgerDigest: "x", status: "committed" }).returning();
  await db.insert(importBatchItems).values({ batchId: batch!.id, sourceKey: "1", plannedAction: "create", status: "committed", targetOrderId: m.id });
  await ensureStock(db);
  return { h, m, t2: t2!.id, cat: cat!.id };
}

describe("合并", () => {
  it("每一类数据都搬过来，库里再没有地方指着合掉的那张；缺的补上，锁定的不动，只算一份钱和一份件数", async () => {
    const { h, m, t2, cat } = await full();
    const emptyBox = h.packageId;
    // 先读一遍，清单和账单都有缓存了，合完要跟着变
    expect((await call(db, "GET", "/api/orders?view=board")).json.orders).toHaveLength(2);
    await call(db, "GET", "/api/bill?year=2026");
    const r = await merged({ keepId: h.id, dropIds: [m.id], itemsFrom: h.id });
    expect(r).toMatchObject({ keepId: h.id, merged: 1, differs: [{ field: "件数", kept: "1 件", dropped: "7 件" }] });
    expect(r.filled).toEqual(expect.arrayContaining(["下单日期", "预计日期", "我的备注"]));
    expect(r.filled).not.toContain("备注");

    // 审计和最近删除之外，再没有合掉的那张和它没了的商品、空包裹的编号
    const text = JSON.stringify(await dump(new Set([...SKIP, "deleted_shipments"])));
    for (const id of [m.id, m.items[0]!.id, emptyBox]) expect(text.includes(id), id).toBe(false);

    const o = (await call(db, "GET", `/api/orders/${h.id}`)).json.order;
    expect(o).toMatchObject({ orderNo: NO, notes: "送朋友", remark: "门口放", expectedDeliveryDate: "2026-12-20", amount: "100.0000" });
    expect(o.items.map((i: { quantity: number }) => i.quantity)).toEqual([1]);
    expect(o.packages.map((p: { trackingNo: string }) => p.trackingNo)).toEqual(["JD9300000001"]);
    expect(await one(h.id)).toMatchObject({ mergeKey: `Amazon.co.jp｜${NO}`, accountKey: null, rowVersion: 2 });
    expect(await one(m.id)).toBeUndefined();
    expect((await db.select().from(events).where(eq(events.objectId, h.id))).map((e) => e.summary).sort()).toEqual(["下单", "发货"]);
    expect((await db.select().from(tasks).where(eq(tasks.objectId, h.id))).map((t) => t.title)).toEqual(["催发货"]);
    expect((await db.select().from(orderTags).where(eq(orderTags.orderId, h.id))).map((t) => t.tagId)).toContain(t2);
    expect(await db.select().from(orderCategories)).toMatchObject([{ orderId: h.id, categoryId: cat }]);
    const pics = await db.select().from(mediaImages);
    expect(pics.filter((p) => p.orderId === h.id)).toHaveLength(3);
    expect(pics.filter((p) => p.isMain)).toHaveLength(1);
    expect(await db.select().from(orderItemAllocations)).toMatchObject([{ orderItemId: h.items[0]!.id, packageId: m.packageId, quantity: 1 }]);
    expect(await db.select().from(notionMirrors)).toMatchObject([{ orderId: h.id, notionPageId: "demo-page" }]);
    const mails = await db.select({ v: sourceRecords.processResult }).from(sourceRecords).orderBy(sourceRecords.externalId);
    expect(mails.map((x) => x.v)).toMatchObject([{ orderId: h.id, packageId: m.packageId }, { arrivalOrderId: h.id }, { linkedOrderIds: [h.id] }]);
    expect((await db.select().from(reviewItems).where(eq(reviewItems.status, "open")))[0]!.candidates).toHaveLength(1);
    expect(await unitsOf(h.id)).toHaveLength(1);

    const list = (await call(db, "GET", "/api/orders?view=board")).json.orders as { id: string }[];
    expect(list.map((x) => x.id)).toEqual([h.id]);
    expect((await call(db, "GET", "/api/bill?year=2026")).json.total.cny).toBe("100");
    expect(await groups()).toEqual([]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "order.merge"))).toMatchObject([{ objectId: h.id, diff: { dropIds: [m.id] } }]);
    expect((await call(db, "GET", "/api/trash")).json.items).toMatchObject([{ orderId: m.id, title: CUP, daysLeft: 30, keepBill: false, stageBefore: "重复的，已合并" }]);
  });

  it.each(["人录的", "邮件的"])("件数以%s为准：恢复后全库和合并前一样", async (from) => {
    const { h, m } = await full();
    const before = await dump();
    await merged({ keepId: h.id, dropIds: [m.id], itemsFrom: from === "人录的" ? h.id : m.id });
    if (from === "邮件的") expect(await unitsOf(h.id)).toHaveLength(7);
    const back = await restore(m.id);
    expect(back.json, back.text).toMatchObject({ failed: [] });
    await ensureStock(db);
    const after = await dump();
    // 件是按订单自动生成的，没动过的那些编号会换；件数和归属要一样
    const loose = (d: Record<string, string[]>) => ({ ...d, stock_units: d.stock_units?.map((u) => { const { id: _i, created_at: _c, ...rest } = JSON.parse(u); return JSON.stringify(rest); }).sort(), stock_moves: d.stock_moves?.length, notion_mirrors: d.notion_mirrors?.filter((x) => x.includes("demo-page")).map((x) => JSON.parse(x).order_id) });
    expect(loose(after)).toEqual(loose(before));
  });

  it("平台、金额、币种：缺的补；两边不一样以保留的为准，并写明", async () => {
    const a = await manual({ platform: "本地录入", set: { amount: null, currency: null } });
    const b = await byMail({ set: { amount: "3000", currency: "JPY" } });
    expect((await merged({ keepId: a.id, dropIds: [b.id] })).filled).toEqual(expect.arrayContaining(["平台", "金额", "币种"]));
    expect(await one(a.id)).toMatchObject({ platform: "Amazon.co.jp", amount: "3000.0000", currency: "JPY", mergeKey: `Amazon.co.jp｜${NO}` });

    const c = await byMail({ no: `\u202b${NO}`, set: { amount: "3200", currency: "JPY" }, items: [{ name: CUP, quantity: 1 }] });
    expect(await merged({ keepId: a.id, dropIds: [c.id] })).toMatchObject({ filled: [], differs: [{ field: "金额", kept: "3000 JPY", dropped: "3200 JPY" }] });
    expect(await one(a.id)).toMatchObject({ amount: "3000.0000" });
  });

  it("金额锁定成空的：不补，只告诉他另一张写了多少", async () => {
    const a = await manual({ set: { amount: null, currency: null, fieldLocks: { amount: { locked: true } } as never } });
    const b = await byMail({ set: { amount: "3000", currency: "JPY" } });
    const r = await merged({ keepId: a.id, dropIds: [b.id] });
    expect(r.differs).toContainEqual({ field: "金额", kept: "没填（锁定了）", dropped: "3000 JPY" });
    expect(await one(a.id)).toMatchObject({ amount: null });
  });

  it("两张单上是同一个单号的包裹：并成一个，轨迹、费用、待办都在，走得更远的状态留下", async () => {
    const a = await manual({ tracking: "JD9300000002" });
    const b = await byMail({ tracking: "jd 9300000002", stage: "delivered" });
    const at = new Date("2026-12-06T03:00:00Z");
    await db.insert(events).values([
      { objectType: "package", objectId: a.packageId, occurredAt: at, summary: "已揽收", fingerprint: "x" },
      { objectType: "package", objectId: a.packageId, occurredAt: at, summary: "清关", fingerprint: "y" },
      { objectType: "package", objectId: b.packageId, occurredAt: at, summary: "已揽收", fingerprint: "x" },
      { objectType: "package", objectId: b.packageId, occurredAt: at, summary: "已签收", fingerprint: "z" },
    ]);
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: b.packageId, amount: "20", currency: "CNY", paidAt: at });
    const before = await dump();
    await merged({ keepId: a.id, dropIds: [b.id] });
    expect(await db.select().from(packages)).toMatchObject([{ id: a.packageId, stage: "delivered" }]);
    expect((await db.select().from(events)).map((e) => [e.objectId, e.summary]).sort()).toEqual([[a.packageId, "已揽收"], [a.packageId, "已签收"], [a.packageId, "清关"]].sort());
    expect(await db.select().from(costEntries)).toMatchObject([{ scopeId: a.packageId }]);
    expect((await restore(b.id)).json.failed).toEqual([]);
    const after = await dump();
    for (const t of ["events", "cost_entries", "order_packages", "order_items"]) expect(after[t], t).toEqual(before[t]);
    expect(await db.select().from(packages)).toHaveLength(2);
  });

  it("同单号的两个包裹各在一个箱里：分不清留哪个，两个都留着并说明", async () => {
    const a = await manual({ tracking: "JD9300000003" });
    const b = await byMail({ tracking: "JD9300000003" });
    for (const packageId of [a.packageId, b.packageId]) {
      const [box] = await db.insert(consolidations).values({ status: "packed" }).returning();
      await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId, role: "inbound" });
    }
    expect((await merged({ keepId: a.id, dropIds: [b.id] })).notes.join()).toMatch(/两个都留着/);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).toHaveLength(2);
  });

  it("三张一起合；再恢复其中一张，另外两张还是合着的", async () => {
    const a = await manual();
    const b = await byMail({ tracking: "JD9300000004" });
    const c = await order({ no: `\u202b${NO}`, tracking: "JD9300000005" });
    expect(await merged({ keepId: a.id, dropIds: [b.id, c.id] })).toMatchObject({ merged: 2 });
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).toHaveLength(2);
    expect((await restore(c.id)).json.failed).toEqual([]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).toMatchObject([{ packageId: b.packageId }]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, c.id))).toMatchObject([{ packageId: c.packageId }]);
  });
});

describe("合掉的单上已取消的包裹", () => {
  it("不带过来，留在最近删除；它上面的费用挂到留下的包裹，待办、图片跟着单子走；恢复后都回去", async () => {
    const a = await manual({ tracking: "JD9300000301" });
    const b = await byMail({ tracking: "JD9300000302", stage: "cancelled" });
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: b.packageId, amount: "9", currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") });
    await db.insert(tasks).values({ type: "follow_up", title: "查件", objectType: "package", objectId: b.packageId });
    await db.insert(mediaImages).values({ orderId: b.id, packageId: b.packageId, kind: "package", mimeType: "image/png", byteSize: 1, data: Buffer.from("x") });
    await ensureStock(db);
    const before = await dump();
    await merged({ keepId: a.id, dropIds: [b.id] });
    expect((await one(a.id))!.status).toBe("运输中");
    expect(await db.select().from(packages)).toMatchObject([{ id: a.packageId }]);
    expect(await db.select().from(costEntries)).toMatchObject([{ scopeId: a.packageId }]);
    expect(await db.select().from(tasks)).toMatchObject([{ objectType: "order", objectId: a.id }]);
    expect(await db.select().from(mediaImages)).toMatchObject([{ orderId: a.id, packageId: null }]);
    expect((await restore(b.id)).json.failed).toEqual([]);
    const after = await dump();
    for (const t of ["packages", "cost_entries", "tasks", "media_images", "order_packages"]) expect(after[t], t).toEqual(before[t]);
  });

  it("不让合：记过费用、留下的单又没有包裹可挂；还在箱子里。都说清原因，什么都没动", async () => {
    const a = await manual();
    const b = await byMail({ tracking: "JD9300000302", stage: "cancelled" });
    const [cost] = await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: b.packageId, amount: "9", currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") }).returning();
    await ensureStock(db);
    let before = await dump();
    const r = await merge({ keepId: a.id, dropIds: [b.id] });
    expect([r.status, r.json.message]).toEqual([409, expect.stringContaining("记过费用")]);
    expect(await dump()).toEqual(before);
    await db.delete(costEntries).where(eq(costEntries.id, cost!.id));
    const [box] = await db.insert(consolidations).values({ status: "packed" }).returning();
    await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId: b.packageId, role: "inbound" });
    await ensureStock(db);
    before = await dump();
    const r2 = await merge({ keepId: a.id, dropIds: [b.id] });
    expect([r2.status, r2.json.message]).toEqual([409, expect.stringContaining("还在箱子里")]);
    expect(await dump()).toEqual(before);
  });

  it("留下的那张是已取消的、件数照正常的那张：合完按没取消算，件都在；它自己已取消的包裹留在最近删除；恢复后原样", async () => {
    const a = await manual({ tracking: "JD9300000301", stage: "cancelled" });
    const b = await byMail();
    for (const o of [a, b]) await refreshOrderStatus(db, o.id);
    await ensureStock(db);
    expect((await one(a.id))!.status).toBe("已取消");
    const before = await dump();
    await merged({ keepId: a.id, dropIds: [b.id], itemsFrom: b.id });
    expect((await one(a.id))!.status).toBe("待发货");
    expect(await unitsOf(a.id)).toHaveLength(7);
    expect(await db.select().from(orderPackages)).toEqual([]);
    expect((await restore(b.id)).json.failed).toEqual([]);
    const after = await dump();
    for (const t of ["orders", "order_items", "packages", "order_packages"]) expect(after[t], t).toEqual(before[t]);
    expect([await unitsOf(a.id), await unitsOf(b.id)].map((l) => l.length)).toEqual([0, 7]);
  });

  it("留下的那张是已取消的、件数也照它，正常的那张却卖过：改成照正常的那张，卖出还在", async () => {
    const a = await manual({ tracking: "JD9300000301", stage: "cancelled" });
    const b = await byMail({ items: [{ name: CUP, quantity: 2 }], tracking: "JD9300000302" });
    for (const o of [a, b]) await refreshOrderStatus(db, o.id);
    await ensureStock(db);
    const unitId = (await unitsOf(b.id))[0]!.id;
    await sell([unitId]);
    const r = await merged({ keepId: a.id, dropIds: [b.id] });
    expect(r.notes).toContainEqual(expect.stringContaining("改成以没取消的那张为准"));
    expect((await one(a.id))!.status).toBe("运输中");
    expect(await unitsOf(a.id)).toMatchObject([{ id: unitId, state: "sold" }, { state: "unlisted" }]);
  });

  it("保留的那张没取消，它自己有一个已取消的包裹：照旧留在它上面", async () => {
    const a = await manual({ tracking: "JD9300000301" });
    const [old] = await db.insert(packages).values({ carrier: "DHL", trackingNo: "JD9300000309", stage: "cancelled" }).returning();
    await db.insert(orderPackages).values({ orderId: a.id, packageId: old!.id });
    const b = await byMail();
    await merged({ keepId: a.id, dropIds: [b.id] });
    expect((await db.select().from(orderPackages)).map((l) => [l.orderId, l.packageId]).sort()).toEqual([[a.id, a.packageId], [a.id, old!.id]].sort());
  });

  it("件数照已取消的那张、别的单也没动过：合完是已取消，写明", async () => {
    const a = await manual({ tracking: "JD9300000301", stage: "cancelled" });
    const b = await byMail();
    for (const o of [a, b]) await refreshOrderStatus(db, o.id);
    const r = await merged({ keepId: a.id, dropIds: [b.id] });
    expect([(await one(a.id))!.status, r.notes]).toEqual(["已取消", [expect.stringContaining("合完这一单是已取消")]]);
  });

  it("三张合一张、一次全部恢复：每张的状态都和合并前一样", async () => {
    const a = await manual({ tracking: "JD9300000301", stage: "at_warehouse" });
    const b = await byMail({ tracking: "JD9300000301", stage: "delivered" });
    const c = await order({ no: `\u202b${NO}` });
    await db.insert(orderPackages).values({ orderId: c.id, packageId: b.packageId });
    for (const o of [a, b, c]) await refreshOrderStatus(db, o.id);
    await ensureStock(db);
    const states = async () => Promise.all([a, b, c].map(async (o) => (await one(o.id))!.status));
    const before = await states();
    for (const flip of [false, true]) {
      await merged({ keepId: a.id, dropIds: [b.id, c.id], itemsFrom: b.id });
      const items = (await call(db, "GET", "/api/trash")).json.items as { id: string }[];
      const ids = items.map((i) => i.id);
      expect((await call(db, "POST", "/api/trash/restore", { ids: flip ? ids.reverse() : ids })).json.failed).toEqual([]);
      expect(await states()).toEqual(before);
    }
  });
});

describe("动过的件一件都不丢", () => {
  it("卖过的在合掉的那张上：搬到保留的单，那笔卖出还在；恢复时跟着回去", async () => {
    const h = await manual({ items: [{ name: CUP, quantity: 2 }] });
    const m = await byMail();
    await ensureStock(db);
    const sold = (await unitsOf(m.id))[4]!;
    const saleId = await sell([sold.id]);
    const r = await merged({ keepId: h.id, dropIds: [m.id], itemsFrom: h.id });
    expect(r.notes).toEqual([]);
    const now = await unitsOf(h.id);
    expect(now.map((u) => [u.state, u.surplus]).sort()).toEqual([["sold", false], ["unlisted", false]]);
    expect(now.some((u) => u.id === sold.id)).toBe(true);
    const sale = (await call(db, "GET", `/api/sales/${saleId}`)).json;
    expect(JSON.stringify(sale)).toContain(sold.id);
    expect((await restore(m.id)).json.failed).toEqual([]);
    await ensureStock(db);
    expect(await unitsOf(h.id)).toHaveLength(2);
    const back = await unitsOf(m.id);
    expect(back).toHaveLength(7);
    expect(back.find((u) => u.id === sold.id)).toMatchObject({ seq: sold.seq, state: "sold" });
  });

  it("只有合掉的那张有、又放不下：改成以那张为准，并说明", async () => {
    const h = await manual();
    const m = await byMail();
    await ensureStock(db);
    await sell((await unitsOf(m.id)).slice(0, 2).map((u) => u.id));
    const r = await merged({ keepId: h.id, dropIds: [m.id], itemsFrom: h.id });
    expect(r.notes.join()).toMatch(/2 件.*改成以那张为准/);
    expect(await unitsOf(h.id)).toHaveLength(7);
    expect(await db.select().from(saleLines)).toHaveLength(2);
  });

  it("两张都有、放不下：不合并，说清是哪件，什么都没动", async () => {
    const h = await manual();
    const m = await byMail();
    await ensureStock(db);
    await sell([(await unitsOf(h.id))[0]!.id]);
    await sell([(await unitsOf(m.id))[2]!.id]);
    const before = await dump();
    const r = await merge({ keepId: h.id, dropIds: [m.id], itemsFrom: h.id });
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/没有合并.*DEMO 保温杯 480ml.*第 3 件/);
    expect(await dump()).toEqual(before);
    // 换成件数够的那张就能合
    await merged({ keepId: h.id, dropIds: [m.id], itemsFrom: m.id });
    expect(await db.select().from(saleLines)).toHaveLength(2);
    expect((await unitsOf(h.id)).filter((u) => u.state === "sold")).toHaveLength(2);
  });
});

describe("点两次、同时改、半路出错", () => {
  it("同时点两次：只合一次，另一次说已经合好了；再点也一样", async () => {
    const h = await manual();
    const m = await byMail({ tracking: "JD9300000006" });
    const body = { keepId: h.id, dropIds: [m.id] };
    const both = await Promise.all([merge(body), merge(body)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => r.json.merged).sort()).toEqual([0, 1]);
    expect(await merged(body)).toMatchObject({ merged: 0, already: true });
    expect((await call(db, "GET", "/api/trash")).json.items).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "order.merge"))).toHaveLength(1);
    expect((await merge({ keepId: m.id, dropIds: [h.id] })).status).toBe(409);
  });

  it("合并前打开的编辑窗口再保存：拿的是旧版本，不会盖掉", async () => {
    const h = await manual();
    const m = await byMail({ set: { expectedDeliveryDate: "2026-12-21" } });
    const [r, edit, stock] = await Promise.all([
      merge({ keepId: h.id, dropIds: [m.id] }),
      call(db, "PATCH", `/api/orders/${h.id}`, { amount: "120", currency: "CNY", expectedVersion: 1, rowVersion: 1 }),
      call(db, "GET", "/api/stock"),
    ]);
    expect([r.status, stock.status]).toEqual([200, 200]);
    // 谁先谁后都行：先改的留下，后改的被挡
    const o = (await one(h.id))!;
    expect(Number(o.amount)).toBe(edit.status === 200 ? 120 : 100);
    expect(o.expectedDeliveryDate).toBe("2026-12-21");
    expect(await unitsOf(h.id)).toHaveLength(1);
    expect((await call(db, "PATCH", `/api/orders/${h.id}`, { amount: "130", currency: "CNY", expectedVersion: 1, rowVersion: 1 })).status).toBe(409);
  });

  it("最后一步写不进去：整批回滚，全库和没点过一样，之后还能合", async () => {
    const { h, m } = await full();
    const before = await dump();
    await db.execute(sql.raw(`create function demo_stop() returns trigger as $$ begin if new.action = 'order.merge' then raise exception 'demo'; end if; return new; end $$ language plpgsql`));
    await db.execute(sql.raw(`create trigger demo_stop before insert on audit_logs for each row execute function demo_stop()`));
    const r = await merge({ keepId: h.id, dropIds: [m.id] }).catch((e: Error) => ({ status: 500, text: e.message }));
    expect(r.status).toBe(500);
    expect(await dump()).toEqual(before);
    await db.execute(sql.raw(`drop trigger demo_stop on audit_logs`));
    await merged({ keepId: h.id, dropIds: [m.id] });
  });

  it("参数不对 400；不是同一单、单子没了 409", async () => {
    const a = await manual();
    const b = await order({ no: "250-9300002-1000002" });
    for (const body of [{}, { keepId: a.id, dropIds: [] }, { keepId: a.id, dropIds: [a.id] }, { keepId: "x", dropIds: [b.id] }, { keepId: a.id, dropIds: "x" }, { keepId: a.id, dropIds: [b.id], itemsFrom: "00000000-0000-4000-8000-000000000000" }])
      expect((await merge(body)).status, JSON.stringify(body)).toBe(400);
    expect((await merge({ keepId: a.id, dropIds: [b.id] })).status).toBe(409);
    expect((await merge({ keepId: a.id, dropIds: ["00000000-0000-4000-8000-000000000000"] })).status).toBe(409);
    expect((await merge({ keepId: "00000000-0000-4000-8000-000000000000", dropIds: [a.id] })).status).toBe(409);
  });

  it("合并后保留的那张又改过：恢复时，改过的不动，没改过的退回去", async () => {
    const h = await manual({ set: { amount: null, currency: null } });
    const m = await byMail({ set: { amount: "3000", currency: "JPY", expectedDeliveryDate: "2026-12-21" } });
    await merged({ keepId: h.id, dropIds: [m.id] });
    await db.update(orders).set({ amount: "2800" }).where(eq(orders.id, h.id));
    expect((await restore(m.id)).json.failed).toEqual([]);
    expect(await one(h.id)).toMatchObject({ amount: "2800.0000", expectedDeliveryDate: null, orderNo: `订单编号 ${NO}` });
    expect(await one(m.id)).toMatchObject({ amount: "3000.0000", expectedDeliveryDate: "2026-12-21", orderNo: NO });
  });

  it("手动改过并锁住的商品名：件数照邮件那张，名字还是手动的；缺的标价补上", async () => {
    const h = await manual({ items: [{ name: "我改的名字", quantity: 1 }], set: { amount: "100", fieldLocks: { itemName: { locked: true } } as never } });
    const m = await byMail({ items: [{ name: CUP, quantity: 3 }] });
    await merged({ keepId: h.id, dropIds: [m.id], itemsFrom: m.id });
    expect(await db.select({ name: orderItems.name, q: orderItems.quantity }).from(orderItems)).toEqual([{ name: "我改的名字", q: 3 }]);

    const c = await order({ no: `\u202b${NO}`, items: [{ name: CUP, quantity: 1, unitPrice: "33", sku: "DEMO-1" }] });
    await merged({ keepId: h.id, dropIds: [c.id] });
    expect((await db.select().from(orderItems))[0]).toMatchObject({ quantity: 3, unitPrice: "33.0000", sku: "DEMO-1" });
  });

  it("保留的那张后来也删了：先让恢复保留的，再恢复合掉的", async () => {
    const h = await manual();
    const m = await byMail();
    await merged({ keepId: h.id, dropIds: [m.id] });
    expect((await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: h.id, packageId: null }], withBill: false })).json.deleted).toHaveLength(1);
    expect((await restore(m.id)).json.failed[0].reason).toMatch(/先恢复那一单/);
    expect((await restore(h.id)).json.failed).toEqual([]);
    expect((await restore(m.id)).json.failed).toEqual([]);
    expect((await groups())[0]!.orders).toHaveLength(2);
  });
});
