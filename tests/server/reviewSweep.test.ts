/** v3.6.0 核实队列自己收拾：信比包裹先到的回头并进去、不重复建单、没单号的不进队列。数据全是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders, packages, reviewItems, sourceRecords, tasks } from "../../server/db/schema.ts";
import { importManualSources, processSourceRecord } from "../../server/services/mailIngest.ts";
import { reviewAuto, settleReviews } from "../../server/services/mailIngest/reviewSweep.ts";
import { createOrder, getOrder, linkPackage, listOrders, trackingOwners } from "../../server/services/orders.ts";
import { ignoreNonLogisticsReviews, listReviewItems, resolveReviewItem } from "../../server/services/reviewItems.ts";

let db: AppDb;
let client: PGlite;
let n = 0;

beforeAll(async () => {
  const mem = await createMemoryDb();
  db = mem.db;
  client = mem.client;
  await applyMigrations(db);
});
afterAll(async () => client.close());

const at = (day: string) => new Date(`${day}T03:00:00.000Z`);
async function mail(input: { subject: string; text: string; day?: string; classification?: string; sender?: string }) {
  const id = `sweep-${++n}@example.com`;
  const [row] = await db
    .insert(sourceRecords)
    .values({ source: "qq_mail", externalId: id, receivedAt: at(input.day ?? "2026-12-10"), subject: input.subject, rawText: input.text, sender: input.sender ?? "DHL Express <noreply@dhl.example>", classification: input.classification ?? "tracking", processStatus: "pending", dedupeKey: `qq_mail｜${id}` })
    .returning();
  return { id: row!.id, result: await processSourceRecord(db, row!.id) };
}
const order = async (orderNo: string, trackingNo: string, stage: "in_transit" | "delivered" = "in_transit", carrier = "DHL") => (await createOrder(db, { platform: "Amazon.co.jp", orderNo, notes: `DEMO ${orderNo}`, items: [{ name: `DEMO 商品 ${orderNo}`, quantity: 1 }], package: { carrier, trackingNo, stage } })).order!;
const courier = (no: string, extra = "") => ({ subject: `Your DHL shipment ${no} is on its way`, text: `Tracking number: ${no}\n${extra}` });

describe("信先到、包裹后建", () => {
  it("先进队列；包裹建好后自动并进去，订单除了到货日什么都不改，待办一起关掉", async () => {
    const { id, result } = await mail(courier("JD9000000101", "Estimated delivery: December 18, 2026"));
    expect(result).toMatchObject({ ok: true, action: "review_enqueued" });
    expect(await settleReviews(db)).toBe(0);
    const o = await order("250-9100001-1000001", "JD9000000101");
    const before = await getOrder(db, o.id);
    expect(await settleReviews(db)).toBe(1);
    expect(await settleReviews(db)).toBe(0);

    const [item] = await db.select().from(reviewItems).where(eq(reviewItems.sourceRecordId, id));
    expect(item).toMatchObject({ status: "resolved", resolution: { action: "auto_link", targetOrderId: o.id } });
    expect((await db.select().from(tasks).where(eq(tasks.objectId, item!.id))).every((t) => t.status === "done")).toBe(true);
    const after = await getOrder(db, o.id);
    expect(after).toMatchObject({ notes: before!.notes, amount: before!.amount, status: before!.status });
    expect(after!.packages).toHaveLength(1);
    expect(await listOrders(db)).toHaveLength(1);
    const auto = await reviewAuto(db, at("2026-12-20"));
    expect(auto.linked).toMatchObject({ total: 1, items: [{ orderId: o.id }] });
  });

  it("没写到货日的只收起核实项，订单的更新时间也不动", async () => {
    await mail(courier("JD9000000102"));
    const o = await order("250-9100002-1000002", "JD9000000102");
    const [a] = await db.select({ t: orders.updatedAt }).from(orders).where(eq(orders.id, o.id));
    expect(await settleReviews(db)).toBe(1);
    const [b] = await db.select({ t: orders.updatedAt }).from(orders).where(eq(orders.id, o.id));
    expect(b!.t.getTime()).toBe(a!.t.getTime());
  });

  it("手动粘贴发货信建好包裹时，队列里的信马上并进去", async () => {
    await mail(courier("JD9000000103"));
    await importManualSources(db, { items: [{ subject: "発送｜250-9100003-1000003", text: "注文番号: 250-9100003-1000003\n追跡番号: JD9000000103\nDHL" }], process: true });
    expect((await listReviewItems(db)).some((r) => JSON.stringify(r.proposed).includes("JD9000000103"))).toBe(false);
  });

  it("MAIL_TRUSTED_SENDERS 开着时，不认识的发件人不自动并", async () => {
    await mail({ ...courier("JD9000000104"), sender: "x@unknown.example" });
    await order("250-9100004-1000004", "JD9000000104");
    process.env.MAIL_TRUSTED_SENDERS = "dhl.example";
    try {
      expect(await settleReviews(db)).toBe(0);
    } finally {
      delete process.env.MAIL_TRUSTED_SENDERS;
    }
    expect(await settleReviews(db)).toBe(1);
  });
});

describe("单号已经在看板里", () => {
  it("新来的快递信直接并进去；承运商叫法不同也认；信里的钱不当货款", async () => {
    const o = await order("250-9100005-1000005", "JD9000000105", "in_transit", "日本邮政");
    const { result } = await mail(courier("JD9000000105", "Duties and taxes: EUR 23.40"));
    expect(result).toMatchObject({ action: "order_updated", orderId: o.id });
    const full = await getOrder(db, o.id);
    expect(full!.packages).toHaveLength(1);
    expect(full!.packages[0]!.carrier).toBe("日本邮政");
    expect(full!.amount).toBeNull();
  });

  it("一个单号挂着几单（合过箱）也不进队列", async () => {
    const a = await order("250-9100006-1000006", "JD9000000106");
    const b = await order("250-9100007-1000007", "JD9000000106");
    const { result } = await mail(courier("JD9000000106"));
    expect(result.ok && result.action).toBe("order_updated");
    for (const o of [a, b]) expect((await getOrder(db, o.id))!.packages).toHaveLength(1);
  });

  it("已签收的不会被晚到的发货信改回运输中，自动和人工关联都一样", async () => {
    const o = await order("250-9100008-1000008", "JD9000000108", "delivered");
    await mail(courier("JD9000000108"));
    await linkPackage(db, o.id, { trackingNo: "JD9000000108", carrier: "DHL", stage: "in_transit", linkSource: "review" });
    const full = await getOrder(db, o.id);
    expect(full!.packages.map((p) => p.stage)).toEqual(["delivered"]);
    expect(full!.status).toBe("已签收");
    // 人在页面上改的照办
    await linkPackage(db, o.id, { trackingNo: "JD9000000108", carrier: "DHL", stage: "in_transit", linkSource: "manual" });
    expect((await db.select().from(packages).where(eq(packages.trackingNo, "JD9000000108")))[0]!.stage).toBe("in_transit");
  });

  it("点「新建」时单号已经有了：并进去，不建第二单；「拆分新建」照旧另建", async () => {
    const { id } = await mail(courier("JD9000000109"));
    const o = await order("250-9100009-1000009", "JD9000000109");
    const count = (await listOrders(db)).length;
    const item = (await listReviewItems(db)).find((r) => r.sourceRecordId === id)!;
    expect(item).toMatchObject({ sameTracking: true, deadEnd: false, known: [{ orderId: o.id, name: "DEMO 商品 250-9100009-1000009" }] });
    const r = await resolveReviewItem(db, item.id, { action: "confirm_create" });
    expect(r).toMatchObject({ ok: true, merged: true, sideEffect: { orderId: o.id } });
    expect(await listOrders(db)).toHaveLength(count);

    const again = await mail({ subject: "x", text: "x" });
    await db.insert(reviewItems).values({ reason: "missing_keys", proposed: { platform: "邮件导入", package: { trackingNo: "JD9000000109", carrier: "DHL" } }, sourceRecordId: again.id });
    const second = (await listReviewItems(db)).find((x) => x.sourceRecordId === again.id)!;
    await resolveReviewItem(db, second.id, { action: "split" });
    expect(await listOrders(db)).toHaveLength(count + 1);
  });

  it("信里只是提到看板里的包裹：列出来给人看，不自动并", async () => {
    const o = await order("250-9100010-1000010", "JD9000000110");
    const { id } = await mail({ subject: "货件已准备好", text: "Buy&Ship 运单号: BSX000777\n货物追踪编号 JD9000000110 3磅", classification: "consolidation" });
    expect(await settleReviews(db)).toBe(0);
    const item = (await listReviewItems(db)).find((r) => r.sourceRecordId === id)!;
    expect(item).toMatchObject({ sameTracking: false, known: [{ orderId: o.id }] });
  });

  it("太短的编号不拿来认包裹", async () => {
    await order("250-9100011-1000011", "AB12345");
    expect((await trackingOwners(db)).has("AB12345")).toBe(false);
  });
});

describe("没有单号的信", () => {
  it("不进队列，在「系统收好的」里能翻到", async () => {
    const { result } = await mail({ subject: "Your order is confirmed", text: "Thanks for your order. We will let you know.", classification: "order", sender: "shop@example.com", day: "2026-12-12" });
    expect(result).toMatchObject({ ok: true, action: "ignored" });
    // 最近收到的排最前
    expect((await reviewAuto(db, at("2026-12-20"))).skipped.items[0]).toMatchObject({ subject: "Your order is confirmed" });
    expect((await reviewAuto(db, at("2027-03-01"))).skipped.total).toBe(0);
  });

  it("亚马逊的、标题说要办事的，还是进队列", async () => {
    for (const subject of ["您的亚马逊订单已发货", "请补充身份证信息以便清关"]) {
      const { result } = await mail({ subject, text: "详情请登录账户查看", classification: "shipment", sender: "a@example.com" });
      expect(result).toMatchObject({ action: "review_enqueued" });
    }
  });

  it("旧的一次收起；有单号的、亚马逊的不动", async () => {
    const { id } = await mail({ subject: "z", text: "z" });
    await db.insert(reviewItems).values({ reason: "extract_fail", proposed: { platform: "Buy&Ship", extract: { merchant: "buyship" } }, sourceRecordId: id });
    const before = await listReviewItems(db);
    const dead = before.filter((r) => r.deadEnd).map((r) => r.id);
    expect(dead).toHaveLength(1);
    expect((await ignoreNonLogisticsReviews(db)).ids).toEqual(dead);
    expect(await listReviewItems(db)).toHaveLength(before.length - 1);
  });
});
