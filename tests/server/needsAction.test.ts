/** 「要你办的」：从来信到首页一行、办好了、又来新信、旧信升级后出现。数据全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import type { BoardToday } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders, reviewItems, sourceRecords, tasks } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest.ts";
import { finishNeeds, needsTodos, reopenNeeds } from "../../server/services/mailIngest/needsAction.ts";
import { settleReviews } from "../../server/services/mailIngest/reviewSweep.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, getOrder, listOrders } from "../../server/services/orders.ts";
import { confirmTrackingMissingKeyReviews, createReviewItem, ignoreNonLogisticsReviews, listReviewItems } from "../../server/services/reviewItems.ts";
import { boardToday } from "../../server/services/stock/view.ts";
import { todayForRole } from "../../server/services/stock/redact.ts";
import { call } from "./googleFake.ts";
import { tidySummary } from "../../server/services/tidy.ts";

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
beforeEach(async () => {
  await db.delete(tasks);
  await db.delete(reviewItems);
  await db.delete(sourceRecords);
});

const FORWARDER = "MyUS <service@myus.com>";
type Mail = { subject: string; text?: string; day?: string; sender?: string };
/** 照收信的路走一遍 */
async function mail(m: Mail) {
  const id = `needs-${++n}@example.com`;
  const got = await upsertSourceRecord(db, { source: "qq_mail", externalId: id, receivedAt: new Date(`${m.day ?? "2026-12-20"}T03:00:00Z`), subject: m.subject, rawText: m.text ?? "", sender: m.sender ?? FORWARDER });
  if (!got.inserted) throw new Error("没存进去");
  return { id: got.record.id, result: await processSourceRecord(db, got.record.id) };
}
const today = async () => (await boardToday(db)).todos[0]!;

describe("首页「要你办的」", () => {
  it("同一个编号的几封并成一行：办什么、哪家、编号、最近哪天、几封；排在最前面", async () => {
    await mail({ subject: "请补充清关资料", text: "转运单号：ZY9000001001", day: "2026-12-18" });
    await mail({ subject: "再次提醒：请补充清关资料", text: "转运单号：zy-9000001001", day: "2026-12-21" });
    await mail({ subject: "请缴纳进口税费", text: "转运单号：ZY9000001001", day: "2026-12-20" });
    await mail({ subject: "Action required: upload your customs documents", text: "Order No. 88000012", day: "2026-12-19" });
    await mail({ subject: "您的包裹已出库", text: "转运单号：ZY9000001001", day: "2026-12-22" });
    const g = await today();
    expect(g).toMatchObject({ kind: "needs", total: 2 });
    expect(g.items.map((i) => [i.title, i.detail])).toEqual([
      ["上传清关资料或身份信息、补缴税费", "MyUS · 转运单 ZY-9000001001 · 最近一封 2026-12-21 · 来过 3 封"],
      ["上传清关资料或身份信息", "MyUS · 转运单 88000012 · 最近一封 2026-12-19 · 来过 1 封"],
    ]);
    expect(g.items[0]!.mail).toMatchObject({ warning: null });
    expect(g.items[0]!.mail!.reviewIds).toHaveLength(3);
    const [last] = await db.select({ subject: sourceRecords.subject }).from(sourceRecords).where(eq(sourceRecords.id, g.items[0]!.mail!.mailId));
    expect(last!.subject).toBe("再次提醒：请补充清关资料");
    // 「看信」打开的是最近一封
    const [item] = await db.select({ subject: sourceRecords.subject }).from(reviewItems).innerJoin(sourceRecords, eq(sourceRecords.id, reviewItems.sourceRecordId)).where(eq(reviewItems.id, g.items[0]!.mail!.reviewIds[0]!));
    expect(item!.subject).toBe("再次提醒：请补充清关资料");
    // 认不出编号的普通信不新建订单
    expect(await listOrders(db)).toHaveLength(0);
  });

  it("没写编号的一封一行，附上标题，不带链接", async () => {
    await mail({ subject: "请上传包裹清关资料 https://bad.example/x bad.example/y" });
    await mail({ subject: "请上传包裹清关资料", day: "2026-12-19" });
    const g = await today();
    expect(g.total).toBe(2);
    expect(g.items[0]!.detail).toBe("MyUS · 没写编号：请上传包裹清关资料 · 最近一封 2026-12-20 · 来过 1 封");
    expect(JSON.stringify(g)).not.toMatch(/http|bad\.example/);
  });

  it("办好了：几封一起收掉，待办也关；同一编号又来新的信，重新出现", async () => {
    const text = "转运单号：ZY9000001002";
    await mail({ subject: "请补充清关资料", text });
    await mail({ subject: "请补充清关资料", text, day: "2026-12-21" });
    const ids = (await today()).items[0]!.mail!.reviewIds;
    // 点之前刚好又来一封，页面上还没有
    await mail({ subject: "请补充清关资料", text, day: "2026-12-22" });
    expect(await finishNeeds(db, ids, "demo")).toMatchObject({ ok: true, done: 2 });
    expect((await today()).items).toMatchObject([{ detail: expect.stringContaining("最近一封 2026-12-22 · 来过 1 封") }]);
    expect(await finishNeeds(db, (await today()).items[0]!.mail!.reviewIds, "demo")).toMatchObject({ ok: true, done: 1 });
    expect(await today()).toMatchObject({ total: 0 });
    expect((await db.select().from(tasks)).every((t) => t.status === "done")).toBe(true);
    expect((await db.select().from(reviewItems))[0]).toMatchObject({ status: "resolved", resolvedBy: "demo", resolution: { action: "handled" } });

    await mail({ subject: "请补充清关资料", text, day: "2026-12-23" });
    expect(await today()).toMatchObject({ total: 1, items: [{ detail: expect.stringContaining("最近一封 2026-12-23 · 来过 1 封") }] });
    // 重复点、混进别的核实项，都不动
    expect(await finishNeeds(db, ids, "demo")).toEqual({ ok: true, done: 0, ids: [] });
    const other = await createReviewItem(db, { reason: "manual", proposed: { platform: "DEMO" } });
    expect(await finishNeeds(db, [other.id], "demo")).toEqual({ ok: true, done: 0, ids: [] });
    expect(await finishNeeds(db, ["不是编号"], "demo")).toMatchObject({ ok: false });
  });

  it("撤销：刚收起来的几封放回来，待办也放回来；别的办法收掉的、自己先勾掉的待办不动", async () => {
    const text = "转运单号：ZY9000001012";
    await mail({ subject: "请补充清关资料", text });
    await mail({ subject: "请补充清关资料", text, day: "2026-12-21" });
    const before = await today();
    const ids = before.items[0]!.mail!.reviewIds;
    const taskOf = async (id: string) => (await db.select().from(tasks).where(eq(tasks.objectId, id)))[0]!;
    // 其中一封的待办，人早就勾掉了
    await db.update(tasks).set({ status: "done", completedAt: new Date("2026-12-21T01:00:00Z") }).where(eq(tasks.objectId, ids[0]!));

    const closed = await finishNeeds(db, ids, "demo");
    if (!closed.ok) throw new Error("没收起来");
    expect([...closed.ids].sort()).toEqual([...ids].sort());
    expect(await today()).toMatchObject({ total: 0 });

    expect(await reopenNeeds(db, closed.ids, "demo")).toEqual({ ok: true, done: 2 });
    expect(await today()).toEqual(before);
    expect((await db.select().from(reviewItems)).every((r) => r.status === "open" && r.resolvedAt === null && r.resolution === null)).toBe(true);
    expect([(await taskOf(ids[0]!)).status, (await taskOf(ids[1]!)).status]).toEqual(["done", "open"]);
    // 再点一次撤销没有别的后果；在核实队列里收起的，撤销不动它
    expect(await reopenNeeds(db, closed.ids, "demo")).toEqual({ ok: true, done: 0 });
    await db.update(reviewItems).set({ status: "ignored", resolution: { action: "ignore" }, resolvedAt: new Date() }).where(eq(reviewItems.id, ids[0]!));
    expect(await reopenNeeds(db, ids, "demo")).toEqual({ ok: true, done: 0 });
    expect(await reopenNeeds(db, [], "demo")).toMatchObject({ ok: false });
  });

  it("以前就在队列里、写着「没认出来」的旧信，升级后也出现", async () => {
    const old = async (reason: string, subject: string, rawText: string | null, sender: string | null, day: number) => {
      const [s] = await db.insert(sourceRecords).values({ source: "qq_mail", externalId: `old-${++n}`, dedupeKey: `old-${n}`, receivedAt: new Date(`2026-11-0${day}T03:00:00Z`), subject, rawText, sender, classification: "action_required", processStatus: "processed" }).returning();
      return createReviewItem(db, { reason, proposed: { platform: "邮件导入", ...(reason === "missing_keys" ? { package: { trackingNo: "ZY9000001009" } } : {}) }, sourceRecordId: s!.id });
    };
    await old("extract_fail", "清关通知", "您好，请尽快上传收件人身份证照片。转运单号：ZY9000001003", FORWARDER, 3);
    await old("missing_keys", "包裹清关资料待提交", null, null, 2);
    await old("extract_fail", "包裹清关进度", "您的包裹正在清关。", FORWARDER, 1);
    expect((await today()).items.map((i) => [i.detail, i.mail!.warning])).toEqual([
      ["MyUS · 转运单 ZY9000001003 · 最近一封 2026-11-03 · 来过 1 封", null],
      ["没认出是哪家 · 运单 ZY9000001009 · 最近一封 2026-11-02 · 来过 1 封", "没记下发件人，先问转运商或快递客服再传"],
    ]);
  });

  it("发件人不是这家自己的域名，写出来", async () => {
    await mail({ subject: "请补充清关资料", text: "您在 MyUS 的包裹到了海关。转运单号：ZY9000001004", sender: '"MyUS <service@myus.com>" <a@customs-upload.example>' });
    expect((await today()).items[0]!.mail!.warning).toBe("发件人是 customs-upload.example，先问转运商客服再传");
  });

  it("「数据整理」里不再重复数；帮手看不到这一组，也不算进总数", async () => {
    await mail({ subject: "请补充清关资料", text: "转运单号：ZY9000001005" });
    await createReviewItem(db, { reason: "manual", proposed: { platform: "DEMO" } });
    expect((await tidySummary(db)).items.find((i) => i.kind === "review")).toMatchObject({ total: 1 });
    const board: BoardToday = await boardToday(db);
    expect(todayForRole(board, "admin").todoTotal).toBe(board.todoTotal);
    const helper = todayForRole(board, "helper");
    expect(helper.todos.some((t) => t.kind === "needs")).toBe(false);
    expect(helper.todoTotal).toBe(board.todoTotal - 1);
    expect(JSON.stringify(helper)).not.toContain("ZY9000001005");
  });
});

describe("收信这一头", () => {
  it("英文、德文、日文的也留下来，正文不丢", async () => {
    for (const m of [
      { subject: "Your parcel is on hold", text: "Please upload your customs documents." },
      { subject: "Ihre Sendung ist beim Zoll", text: "Bitte überweisen Sie die Einfuhrabgaben." },
      { subject: "お荷物の通関について", text: "通関書類をご提出ください。" },
    ]) {
      const { id, result } = await mail({ ...m, sender: "a@courier.example" });
      expect(result, m.subject).toMatchObject({ ok: true, action: "review_enqueued" });
      const [row] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, id));
      expect(row).toMatchObject({ classification: "action_required", rawText: m.text });
    }
    expect((await today()).total).toBe(3);
  });

  it("整页网页的信：前面三万字、十几万字都是样式，要办的那句在后面，收进来、首页都认得", async () => {
    const page = (n: number, no: string) => `<html><head><style>${".demo > td { color: red; padding: 1px }\n".repeat(n)}</style></head><body><p>您的包裹到了海关。</p><p>请尽快提交身份证等信息。</p><p>转运单号：${no}</p></body></html>`;
    await mail({ subject: "清关通知", text: page(900, "ZY9000001007"), day: "2026-12-19" });
    await mail({ subject: "清关通知", text: page(4000, "ZY9000001008") }); // 比最多存的还长
    expect((await today()).items.map((i) => i.detail)).toEqual(["MyUS · 转运单 ZY9000001008 · 最近一封 2026-12-20 · 来过 1 封", "MyUS · 转运单 ZY9000001007 · 最近一封 2026-12-19 · 来过 1 封"]);
  });

  it("广告、已经办完的照旧不进队列", async () => {
    await mail({ subject: "20% off customs documents service", text: "Please upload your customs documents." });
    await mail({ subject: "We have received your customs documents", text: "Thank you." });
    expect(await today()).toMatchObject({ total: 0 });
    expect(await listReviewItems(db)).toHaveLength(0);
  });

  it("单号已经在看板里的：归到那一单，首页照样提醒；「不交就取消」不会把单取消，税费不当成买入价", async () => {
    const o = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-9200001-1000001", items: [{ name: "DEMO 商品", quantity: 1 }], package: { carrier: "DHL", trackingNo: "JD9000000901", stage: "in_transit" } })).order!;
    const { result } = await mail({ subject: "Action required: pay import duties for your shipment", text: "Tracking number: JD9000000901\nTotal: JPY 1,200\nOrders without payment will be cancelled.\nCanceled orders are not delivered.", sender: "DHL <noreply@dhl.com>" });
    expect(result).toMatchObject({ ok: true, action: "order_updated", orderId: o.id });
    const after = await getOrder(db, o.id);
    expect(after).toMatchObject({ status: o.status, amount: null });
    expect((await today()).items).toMatchObject([{ title: "补缴税费", detail: "DHL · 运单 JD9000000901 · 最近一封 2026-12-20 · 来过 1 封" }]);
    const [item] = await listReviewItems(db);
    expect(item).toMatchObject({ reason: "needs_action", deadEnd: false, needs: { text: "补缴税费", warning: null } });
    await db.delete(orders).where(eq(orders.id, o.id));
  });

  it("写着编号、看板里没有的，不新建单", async () => {
    await mail({ subject: "请补充清关资料", text: "平台：DEMO 转运\n订单号：88000099" });
    expect(await listOrders(db)).toHaveLength(0);
    expect((await today()).total).toBe(1);
  });

  it("自动收拾、批量收起、批量建单都不动它", async () => {
    await mail({ subject: "包裹清关资料待提交", text: "Tracking number: JD9000000902", sender: "DHL <noreply@dhl.com>" });
    await db.update(reviewItems).set({ reason: "missing_keys" }); // 旧信的记号
    await mail({ subject: "账单：请缴纳包裹进口税费" });
    const o = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-9200002-1000002", package: { carrier: "DHL", trackingNo: "JD9000000902", stage: "in_transit" } })).order!;
    expect(await settleReviews(db)).toBe(0);
    expect((await ignoreNonLogisticsReviews(db, { actor: "demo" })).ignored).toBe(0);
    expect((await confirmTrackingMissingKeyReviews(db, { actor: "demo" })).created).toBe(0);
    expect(await today()).toMatchObject({ total: 2 });
    await db.delete(orders).where(eq(orders.id, o.id));
  });
});

it("认信只认一遍：第二次不再读正文", async () => {
  await mail({ subject: "请补充清关资料", text: "转运单号：ZY9000001006" });
  const first = await needsTodos(db);
  await db.update(sourceRecords).set({ rawText: "改掉了", subject: "改掉了" });
  expect((await needsTodos(db))[0]!.title).toBe(first[0]!.title);
});

it("首页那一行附上的标题不带网址，没写 http 的也去", async () => {
  await mail({ subject: "请上传包裹清关资料 https://bad.example/x bad.example/y" });
  expect((await today()).items[0]!.detail).toContain("没写编号：请上传包裹清关资料 · ");
});

it("打开原信时写明是不是要你办的：办好了、收起来以后也一样", async () => {
  const needsOf = async (id: string) => ((await call(db, "GET", `/api/mail/sources/${id}`)).json as { source: { needs: boolean } }).source.needs;
  const ask = await mail({ subject: "请补充清关资料", text: "转运单号：ZY9000001077" });
  const plain = await mail({ subject: "您的包裹已出库", text: "转运单号：ZY9000001077" });
  expect(await needsOf(ask.id)).toBe(true);
  expect(await needsOf(plain.id)).toBe(false);
  await finishNeeds(db, (await today()).items[0]!.mail!.reviewIds, "demo");
  expect((await today()).total).toBe(0);
  expect(await needsOf(ask.id)).toBe(true);
});
