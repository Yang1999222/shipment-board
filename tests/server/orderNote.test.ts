/**
 * 从核实队列新建的单，备注里跟着「；核实确认创建 #…」：列表、详情、挑单、合并、账单、最近删除、写给 Notion 的，看到的都是干净的，
 * 库里存着的一个字不改。新建的单不再写这几句。单号、商品、信全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { deletedShipments, orderItems, orders } from "../../server/db/schema.ts";
import { buildBill } from "../../server/services/bill.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { applyMailExtractUpdate, createOrder, getOrder, listOrders, patchOrderFields } from "../../server/services/orders.ts";
import { duplicateGroups } from "../../server/services/orders/duplicates.ts";
import { mergeOrders } from "../../server/services/orders/merge.ts";
import { describeChoices } from "../../server/services/reviewChoices.ts";
import { createReviewItem, listReviewItems, resolveReviewItem } from "../../server/services/reviewItems.ts";
import { deleteShipments, listTrash, restoreTrash } from "../../server/services/trash.ts";
import { orderToNotionFlat } from "../../src/domain/notionMirror.ts";
import { orderTitle } from "../../src/lib/orderPick.ts";
import type { ApiOrder } from "../../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../../src/lib/serverOrders.ts";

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
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, consolidations, cost_entries, stock_units, review_items, deleted_shipments, tasks CASCADE"));

const NO = "250-9610001-1000001";
const TRACK = "JD9600000000001";
const INSIDE = /核实|作为订单键|批量确认|#1a2b3c4d/;
const NAMED = "DEMO 保温杯；核实确认创建 #1a2b3c4d";
const BARE = `以运单 ${TRACK} 作为订单键；核实确认创建 #1a2b3c4d`;
/** 以前留下的样子：备注里带着看板自己记的几句 */
async function old(notes: string, more: { orderNo?: string; items?: { name: string; quantity: number }[]; accountKey?: string } = {}) {
  const { order } = await createOrder(db, { platform: "Amazon.co.jp", orderNo: more.orderNo ?? NO, accountKey: more.accountKey, items: more.items, actor: "user" });
  await db.update(orders).set({ notes }).where(eq(orders.id, order!.id));
  return order!.id;
}
const stored = async (id: string) => (await db.select({ notes: orders.notes }).from(orders).where(eq(orders.id, id)))[0]?.notes;

describe("以前建的单，看到的是干净的，存着的不改", () => {
  it.each<["board" | "full"]>([["board"], ["full"]])("列表（%s）、详情、标题", async (view) => {
    const a = await old(NAMED);
    const b = await old(BARE, { orderNo: TRACK, accountKey: "trk|confirm_create|1a2b3c4d" });
    const list = await listOrders(db, {}, view);
    expect(Object.fromEntries(list.map((o) => [o.id, o.notes]))).toEqual({ [a]: "DEMO 保温杯", [b]: null });
    expect([(await getOrder(db, a))!.notes, (await getOrder(db, b))!.notes]).toEqual(["DEMO 保温杯", null]);
    const cards = JSON.parse(JSON.stringify(list)).flatMap((o: ApiOrder) => apiOrderToShipments(o)) as ReturnType<typeof apiOrderToShipments>;
    expect(Object.fromEntries(cards.map((s) => [s.serverOrderId, [s.name, s.item, s.note]]))).toEqual({ [a]: ["DEMO 保温杯", "DEMO 保温杯", "DEMO 保温杯"], [b]: [`Amazon.co.jp｜${TRACK}`, "", ""] });
    expect((JSON.parse(JSON.stringify(list)) as ApiOrder[]).map(orderTitle).sort()).toEqual(["DEMO 保温杯", TRACK].sort());
    expect([await stored(a), await stored(b)]).toEqual([NAMED, BARE]);
  });

  it("最新动态里带进去的也去掉", async () => {
    const id = await old(NAMED);
    await db.update(orders).set({ latestSummary: NAMED }).where(eq(orders.id, id));
    expect([(await listOrders(db, {}, "board"))[0]!.latestSummary, (await getOrder(db, id))!.latestSummary]).toEqual(["DEMO 保温杯", "DEMO 保温杯"]);
  });

  it("核实队列里挑单、重复的单、账单、写给 Notion 的", async () => {
    const a = await old(NAMED);
    const [{ id: b }] = (await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `订单编号 ${NO}`, mergeKey: `Amazon.co.jp｜订单编号 ${NO}`, status: "待发货", notes: NAMED }).returning()) as [{ id: string }];
    const bare = await old(BARE, { orderNo: TRACK, accountKey: "trk|confirm_create|1a2b3c4d" });
    await db.update(orders).set({ orderNo: null }).where(eq(orders.id, bare));
    expect([...(await describeChoices(db, [a, bare])).values()].map((c) => c.name)).toEqual(expect.arrayContaining([NO, "没有名字的单"]));
    expect((await duplicateGroups(db)).flatMap((g) => g.orders.map((o) => o.name))).toEqual(["DEMO 保温杯", "DEMO 保温杯"]);
    expect((await buildBill(db, { fetchHistory: false })).orders.map((o) => o.title).sort()).toEqual(["Amazon.co.jp", "DEMO 保温杯", "DEMO 保温杯"]);
    for (const id of [a, b, bare]) expect(JSON.stringify(orderToNotionFlat((await getOrder(db, id))!))).not.toMatch(INSIDE);
  });

  it("来信的单号已经在看板里：写的是哪一单，名字是干净的", async () => {
    const id = await old(NAMED);
    await db.execute(`INSERT INTO packages (id, tracking_no, carrier, stage) VALUES ('00000000-0000-4000-8000-000000000001', '${TRACK}', '京东', 'in_transit')`);
    await db.execute(`INSERT INTO order_packages (order_id, package_id, link_source) VALUES ('${id}', '00000000-0000-4000-8000-000000000001', 'manual')`);
    await createReviewItem(db, { reason: "tracking_missing_key", proposed: { trackingNo: TRACK, notes: "包裹在路上" } });
    expect((await listReviewItems(db, { status: "open" })).map((r) => r.known)).toEqual([[expect.objectContaining({ orderId: id, name: "DEMO 保温杯" })]]);
  });

  it("删到最近删除里的，标题干净；以前就在里面的也是", async () => {
    const id = await old(BARE, { orderNo: TRACK, accountKey: "trk|confirm_create|1a2b3c4d" });
    await deleteShipments(db, [{ orderId: id }], { withBill: true, actor: "user" });
    expect((await listTrash(db)).items.map((t) => t.title)).toEqual([TRACK]);
    await db.update(deletedShipments).set({ title: `以运单 ${TRACK} 作为订单键` });
    expect((await listTrash(db)).items.map((t) => t.title)).toEqual(["Amazon.co.jp"]);
  });

  it("人改过备注再保存：存的就是人看到、写下的", async () => {
    const id = await old(NAMED);
    const done = await patchOrderFields(db, id, { notes: "DEMO 保温杯（送人）", actor: "user" });
    expect(done).toMatchObject({ ok: true, order: { notes: "DEMO 保温杯（送人）" } });
    expect(await stored(id)).toBe("DEMO 保温杯（送人）");
  });
});

describe("合并重复的单", () => {
  /** 同一个订单号的两张；第二张直接写库，单号写法不同才放得进去 */
  async function pair(mine: string | null, theirs: string, lock = false) {
    const { order } = await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: "DEMO 保温杯", quantity: 1 }], actor: "user" });
    await db.update(orders).set({ notes: mine, ...(lock ? { fieldLocks: { notes: { locked: true, lockedAt: "2026-12-20T00:00:00.000Z", lockedBy: "user" } } } : {}) }).where(eq(orders.id, order!.id));
    const [other] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `订单编号 ${NO}`, mergeKey: `Amazon.co.jp｜订单编号 ${NO}`, status: "待发货", notes: theirs }).returning();
    return { keep: order!.id, drop: other!.id };
  }
  const merge = async (p: { keep: string; drop: string }) => {
    const done = await mergeOrders(db, { keepId: p.keep, dropIds: [p.drop] });
    expect(done).toMatchObject({ ok: true });
    return done as Extract<typeof done, { ok: true }>;
  };

  it("那张只写着商品名和看板自己的几句：不接过来", async () => {
    for (const theirs of [NAMED, BARE]) {
      await client.exec("TRUNCATE orders CASCADE");
      const p = await pair("给朋友带的", theirs);
      expect((await merge(p)).filled).not.toContain("备注");
      expect(await stored(p.keep)).toBe("给朋友带的");
    }
  });

  it("那张有人写的字：接过来，看到的没有那几句；恢复以后两张各回各的", async () => {
    const p = await pair("给朋友带的", "要礼盒；核实确认创建 #1a2b3c4d");
    expect((await merge(p)).filled).toContain("备注");
    expect((await getOrder(db, p.keep))!.notes).toBe("给朋友带的；要礼盒");
    const [gone] = (await listTrash(db)).items;
    expect(await restoreTrash(db, [gone!.id], { actor: "user" })).toMatchObject({ ok: true, failed: [] });
    expect([await stored(p.keep), await stored(p.drop)]).toEqual(["给朋友带的", "要礼盒；核实确认创建 #1a2b3c4d"]);
  });

  it("备注锁着、两张写的不一样：提示里也是干净的；只差那几句的不提示", async () => {
    const p = await pair("DEMO 保温杯；核实确认创建 #99887766", "要礼盒；核实确认创建 #1a2b3c4d", true);
    const notes = async (pair: { keep: string; drop: string }) => (await merge(pair)).differs.filter((d) => d.field === "备注");
    expect(await notes(p)).toEqual([{ field: "备注", kept: "DEMO 保温杯", dropped: "要礼盒" }]);
    await client.exec("TRUNCATE orders CASCADE");
    expect(await notes(await pair("要礼盒", "要礼盒；核实确认创建 #1a2b3c4d", true))).toEqual([]);
  });
});

describe("后来的信", () => {
  it("写了更全的商品名：换上，不会因为备注里那几句更长就不换", async () => {
    const id = await old("DEMO 保温…；以运单 JD9600000000001 作为订单键；核实确认创建 #1a2b3c4d");
    await applyMailExtractUpdate(db, id, { notes: "DEMO 保温杯 500ml 蓝色" });
    expect([await stored(id), (await getOrder(db, id))!.latestSummary]).toEqual(["DEMO 保温杯 500ml 蓝色", "DEMO 保温杯 500ml 蓝色"]);
  });

  it("名字不比现在的全、没写名字：存着的备注一个字不动", async () => {
    const id = await old(NAMED);
    await applyMailExtractUpdate(db, id, { notes: "DEMO 保" });
    await applyMailExtractUpdate(db, id, { status: "运输中" });
    expect([await stored(id), (await getOrder(db, id))!.latestSummary]).toEqual([NAMED, "DEMO 保温杯"]);
  });

  it("打开详情时从旧信里补全商品名，也不受那几句影响", async () => {
    const id = await old("DEMO 保温；核实确认创建 #1a2b3c4d", { items: [{ name: "DEMO 保温", quantity: 1 }] });
    await upsertSourceRecord(db, { source: "qq_mail", externalId: `note${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 20)), subject: "已发货：“DEMO 保温杯 500ml”", sender: "order-update@amazon.co.jp", rawText: `Amazon.co.jp\n订单编号 ${NO}\n* DEMO 保温杯 500ml\n数量: 1\n1,980 JPY\n` });
    expect(await getOrder(db, id)).toMatchObject({ notes: "DEMO 保温杯 500ml", items: [{ name: "DEMO 保温杯 500ml" }] });
  });
});

describe("现在从核实队列新建的单，不再写这几句", () => {
  const letter = (subject: string, body: string) => upsertSourceRecord(db, { source: "qq_mail", externalId: `note${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 20, 0, n)), subject, sender: "order-update@amazon.co.jp", rawText: body });
  it("按订单号新建、拆分新建、按快递单号新建", async () => {
    const made = async (action: "confirm_create" | "split", proposed: Record<string, unknown>) => {
      const { id } = (await createReviewItem(db, { reason: "same_order_unclear", proposed }))!;
      const done = await resolveReviewItem(db, id, { action, actor: "user" });
      expect(done).toMatchObject({ ok: true });
      return id;
    };
    await made("confirm_create", { platform: "Amazon.co.jp", orderNo: NO, notes: "DEMO 保温杯" });
    await made("split", { platform: "Amazon.co.jp", orderNo: "250-9610002-1000002", notes: "DEMO 毛巾" });
    await made("confirm_create", { platform: "京东", trackingNo: TRACK, carrier: "京东" });
    expect((await db.select({ no: orders.orderNo, notes: orders.notes }).from(orders).orderBy(orders.orderNo)).map((o) => [o.no, o.notes])).toEqual([[NO, "DEMO 保温杯"], ["250-9610002-1000002", "DEMO 毛巾"], [TRACK, null]]);
  });

  it("没读到商品名的信，新建后标题写平台和单号；后来的信写了商品，标题就换成商品名", async () => {
    const { record } = await letter("お客様への重要なお知らせ", `Amazon.co.jp\n注文番号 ${NO}\nご確認ください。\n`);
    await processSourceRecord(db, record.id);
    const [item] = await listReviewItems(db, { status: "open" });
    if (item) await resolveReviewItem(db, item.id, { action: "confirm_create", actor: "user" });
    const [order] = await db.select().from(orders);
    expect(order!.notes ?? "").not.toMatch(INSIDE);
    const ship = await letter("発送済み：「DEMO 保温杯」", `Amazon.co.jp\n注文番号 ${NO}\n追跡番号: ${TRACK}\n* DEMO 保温杯\n数量: 1\n1,980 JPY\n`);
    await processSourceRecord(db, ship.record.id);
    expect((await db.select().from(orderItems)).map((i) => i.name)).toEqual(["DEMO 保温杯"]);
    expect(apiOrderToShipments(JSON.parse(JSON.stringify((await listOrders(db, {}, "board"))[0])) as ApiOrder)[0]!.name).toBe("DEMO 保温杯");
  });
});
