/** v3.7 平台、承运商写法统一：新写入、筛选合并、旧数据统一、撞单、重复提交、帮手。数据全是编造的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { StockPage } from "../../shared/contracts/stock.ts";
import type { TidyNames, TidyNamesResult } from "../../shared/contracts/tidyNames.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, consolidations, orderItems, orderPackages, orders, packageLegs, packages, productPresets, sourceRecords, stockSettings } from "../../server/db/schema.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { purchaseSummary } from "../../server/services/ai/analysis.ts";
import { createMemoryNotionClient } from "../../server/services/notionClient.ts";
import { createOrder, linkPackage, listMatchCandidates, listOrders, patchOrderFields } from "../../server/services/orders.ts";
import { call } from "./googleFake.ts";

const NO = "250-0000001-0000001";
let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
}, 60_000);
afterEach(() => client.close());

/** 直接写库，模拟升级前存的写法。 */
async function old(platform: string, orderNo: string | null, carrier?: string, trackingNo = "DEMOTRACK0001") {
  const [o] = await db.insert(orders).values({ platform, orderNo, mergeKey: orderNo ? `${platform}｜${orderNo}` : null, currency: "CNY", amount: "10" }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: `DEMO ${platform}` });
  if (!carrier) return { id: o!.id, packageId: "" };
  const [p] = await db.insert(packages).values({ carrier, trackingNo, carrierTrackingKey: `${carrier.toLowerCase()}｜${trackingNo}`, stage: "in_transit" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  await db.insert(packageLegs).values({ packageId: p!.id, seq: 1, carrier, trackingNo, carrierTrackingKey: p!.carrierTrackingKey, stage: "in_transit" });
  return { id: o!.id, packageId: p!.id };
}
const orderRow = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
const preview = async () => (await call(db, "GET", "/api/tidy/names")).json as TidyNames;
const apply = (platforms?: Record<string, string>) => call(db, "POST", "/api/tidy/names", { apply: true, ...(platforms ? { platforms } : {}) });

describe("新写入先统一", () => {
  it("平台、承运商存统一写法；认不出的跟着已有的写法", async () => {
    const a = await createOrder(db, { platform: "日亚", orderNo: NO, package: { carrier: "ecms", trackingNo: "DEMOTRACK0001" } });
    expect(a.order).toMatchObject({ platform: "Amazon.co.jp", mergeKey: `Amazon.co.jp｜${NO}` });
    expect(a.package).toMatchObject({ carrier: "ECMS" });
    await createOrder(db, { platform: "Demo Shop", orderNo: "D-1000001" });
    expect((await createOrder(db, { platform: "demoshop", orderNo: "D-1000002" })).order!.platform).toBe("Demo Shop");
  });
  it("旧单是另一种写法，再录同一单不会多建", async () => {
    const o = await old("amazon.co.jp", NO);
    expect(await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO })).toMatchObject({ conflict: "duplicate_merge_key", existing: { id: o.id } });
    // 亚马逊的单号全站唯一，写了账号也是同一单；别的平台账号不同才算两单
    expect((await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, accountKey: "b" })).conflict).toBe("duplicate_merge_key");
    for (const accountKey of ["a", "b"]) expect((await createOrder(db, { platform: "Demo Shop", orderNo: "D-1000001", accountKey })).conflict).toBeNull();
  });
  it("改字段：只改大小写照写的存，不算人选过平台；撞旧写法的单拦下", async () => {
    const o = await old("demoshop", "D-1000001");
    expect((await patchOrderFields(db, o.id, { platform: "DemoShop" })).ok).toBe(true);
    expect(await orderRow(o.id)).toMatchObject({ platform: "DemoShop", siteSource: null });
    await old("amazon.co.jp", NO);
    const b = await old("Amazon.de", NO);
    expect(await patchOrderFields(db, b.id, { platform: "日亚" })).toMatchObject({ ok: false, conflict: "duplicate_merge_key" });
  });
  it("同一个包裹承运商写法不同，认成同一个", async () => {
    const o = await old("Amazon.co.jp", NO, "顺丰");
    const p = await linkPackage(db, o.id, { carrier: "顺丰速运", trackingNo: "DEMOTRACK0001" });
    expect(p!.id).toBe(o.packageId);
    expect((await listMatchCandidates(db)).map((c) => c.trackingKey)).toContain("顺丰速运｜DEMOTRACK0001");
  });
});

it("旧写法没改之前，筛选和统计已经合成一个", async () => {
  await old("amazon.co.jp", NO, "ecms");
  await old("Amazon.co.jp", "250-0000001-0000002", "ECMS", "DEMOTRACK0002");
  expect(await listOrders(db, { platform: "Amazon.co.jp" })).toHaveLength(2);
  const stock = (await call(db, "GET", "/api/stock?status=all&site=Amazon.co.jp")).json as StockPage;
  expect(stock.facets.sites).toEqual(["Amazon.co.jp"]);
  expect(stock.units).toHaveLength(2);
  for (const [groupBy, label] of [["platform", "Amazon.co.jp"], ["carrier", "ECMS"]]) {
    const { data } = await purchaseSummary(db, { groupBy, allowAmount: true, nowMs: Date.now() });
    expect(data.rows).toMatchObject([{ label, orders: 2 }]);
  }
});

describe("旧数据统一", () => {
  it("先看后改：平台、承运商、订单号、合并键、单号键一起改；再点一次没有可改的", async () => {
    const a = await old("amazon.co.jp", `订单编号：${NO}`, "ecms");
    await db.update(orders).set({ fieldLocks: { platform: { locked: true, lockedAt: "2026-01-01", lockedBy: "demo" } } }).where(eq(orders.id, a.id));
    await old("Demo Shop", "D-1000001");
    await old("Demo Shop", "D-1000002");
    const c = await old("demoshop", "D-1000003");
    await db.insert(consolidations).values({ carrier: "ecms", status: "shipped" });

    const p = await preview();
    expect(p.changes).toEqual([
      { kind: "platform", from: "amazon.co.jp", to: "Amazon.co.jp", count: 1 },
      { kind: "platform", from: "demoshop", to: "Demo Shop", count: 1 },
      { kind: "carrier", from: "ecms", to: "ECMS", count: 2 },
      { kind: "orderNo", from: `订单编号：${NO}`, to: NO, count: 1 },
    ]);
    expect(p.orders).toBe(2);
    expect(await orderRow(a.id)).toMatchObject({ platform: "amazon.co.jp", rowVersion: 1 });

    const before = await orderRow(a.id);
    expect((await apply()).json).toMatchObject({ ok: true, orders: 2, packages: 1, skipped: [] });
    const after = await orderRow(a.id);
    expect(after).toMatchObject({ platform: "Amazon.co.jp", orderNo: NO, mergeKey: `Amazon.co.jp｜${NO}`, rowVersion: 2, siteSource: null, fieldLocks: before.fieldLocks, updatedAt: before.updatedAt });
    expect((await orderRow(c.id)).platform).toBe("Demo Shop");
    const key = { carrier: "ECMS", carrierTrackingKey: "ecms｜DEMOTRACK0001" };
    expect((await db.select().from(packages))[0]).toMatchObject(key);
    expect((await db.select().from(packageLegs))[0]).toMatchObject(key);
    expect((await db.select().from(consolidations))[0]!.carrier).toBe("ECMS");

    expect((await apply()).json).toMatchObject({ orders: 0, packages: 0 });
    expect((await db.select().from(auditLogs)).filter((l) => l.action === "names.tidy")).toHaveLength(1);
    expect(await preview()).toMatchObject({ changes: [], orders: 0 });
  });

  it("占位字：订单号看得出站点给建议，选了才改；选过的重复提交不再改", async () => {
    const a = await old("邮件导入", NO);
    const b = await old("本地录入", "DEMO-77");
    expect((await preview()).unknown).toEqual([
      { orderId: a.id, orderNo: NO, name: "DEMO 邮件导入", platform: "邮件导入", suggest: "Amazon.co.jp" },
      { orderId: b.id, orderNo: "DEMO-77", name: "DEMO 本地录入", platform: "本地录入", suggest: null },
    ]);
    expect((await apply()).json).toMatchObject({ orders: 0 });
    expect((await apply({ [a.id]: "日亚" })).json).toMatchObject({ orders: 1 });
    expect(await orderRow(a.id)).toMatchObject({ platform: "Amazon.co.jp", mergeKey: `Amazon.co.jp｜${NO}`, siteSource: "manual", fieldLocks: { platform: { locked: true } } });
    expect((await apply({ [a.id]: "Amazon.de" })).json).toMatchObject({ orders: 0 });
    expect((await orderRow(a.id)).platform).toBe("Amazon.co.jp");
  });

  it("会和另一单撞的不改，列出来；别的照改", async () => {
    await old("Amazon.co.jp", NO);
    const dup = await old("amazon.co.jp", NO);
    const ok = await old("amazon.de", "302-0000001-0000001");
    const held = await old("邮件导入", NO);
    expect((await preview()).conflicts).toMatchObject([{ orderId: dup.id, to: "Amazon.co.jp" }]);
    const r = (await apply({ [held.id]: "Amazon.co.jp" })).json as TidyNamesResult;
    expect(r.orders).toBe(1);
    expect(r.skipped.map((s) => s.orderId)).toEqual([dup.id, held.id]);
    expect((await orderRow(dup.id)).platform).toBe("amazon.co.jp");
    expect((await orderRow(ok.id)).platform).toBe("Amazon.de");
  });

  it("说过「不是重复的」：平台照改，合并键先不换，不再叫人先合并", async () => {
    const a = await old("Amazon.co.jp", NO);
    const b = await old("本地录入", NO);
    const c = await old("amazon.co.jp", `订单编号：${NO}`);
    // 还没看过的照旧拦下
    expect(((await apply({ [b.id]: "Amazon.co.jp" })).json as TidyNamesResult).skipped.map((s) => s.orderId)).toEqual([b.id, c.id]);
    expect((await call(db, "POST", "/api/orders/duplicates/keep", { orderIds: [a.id, b.id, c.id] })).status).toBe(200);
    expect(await preview()).toMatchObject({ conflicts: [], orders: 1 });
    expect((await apply({ [b.id]: "Amazon.co.jp" })).json).toMatchObject({ orders: 2, skipped: [] });
    expect(await orderRow(b.id)).toMatchObject({ platform: "Amazon.co.jp", orderNo: NO, mergeKey: `本地录入｜${NO}` });
    expect(await orderRow(c.id)).toMatchObject({ platform: "Amazon.co.jp", orderNo: NO, mergeKey: `amazon.co.jp｜订单编号：${NO}` });
    expect(await preview()).toMatchObject({ changes: [], unknown: [], conflicts: [] });
  });

  it("「重复的订单」里现在看不到的，不能叫人先合并：照改，改完就列出来", async () => {
    const a = await old("Demo Shop", "D-1000001");
    const b = await old("本地录入", "D-1000001");
    const groups = async () => (await call(db, "GET", "/api/orders/duplicates")).json.groups as { orders: { id: string }[] }[];
    expect(await groups()).toEqual([]);
    expect((await apply({ [b.id]: "Demo Shop" })).json).toMatchObject({ orders: 1, skipped: [] });
    expect((await orderRow(b.id)).platform).toBe("Demo Shop");
    expect((await groups()).map((g) => g.orders.map((o) => o.id).sort())).toEqual([[a.id, b.id].sort()]);
  });

  it("平台改对以后马上从邮件补价格，「按邮件核对」里不再冒出来", async () => {
    const o = await old("邮件导入", NO);
    await db.update(orders).set({ amount: null }).where(eq(orders.id, o.id));
    await db.insert(sourceRecords).values({
      source: "qq_mail", externalId: "m1", dedupeKey: "m1", receivedAt: new Date(), subject: "已订购：“DEMO 保温杯”", sender: "auto-confirm@amazon.co.jp", processStatus: "processed",
      rawText: `订单编号\n${NO}\n\n* DEMO 保温杯\n  数量: 1\n  3000 JPY\n\n总价\n3000 JPY\n`, processResult: { action: "order_created", orderId: o.id, amountFor: [NO.replaceAll("-", "")] },
    });
    expect((await call(db, "GET", "/api/stock/mail-check")).json.fixes).toEqual([]);
    expect((await apply({ [o.id]: "Amazon.co.jp" })).json).toMatchObject({ orders: 1, priced: 1 });
    expect(await orderRow(o.id)).toMatchObject({ amount: "3000.0000", currency: "JPY" });
    expect((await call(db, "GET", "/api/stock/mail-check")).json.fixes).toEqual([]);
  });

  it("常用商品的平台跟着改，也写进操作记录", async () => {
    const [p] = await db.insert(productPresets).values({ name: "DEMO 保温杯", nameKey: "demo 保温杯", platform: "amazon.co.jp" } as never).returning();
    expect((await apply()).json).toMatchObject({ orders: 0, packages: 0 });
    const logs = (await db.select().from(auditLogs)).filter((l) => l.action === "names.tidy");
    expect(logs).toMatchObject([{ summary: "统一写法：0 单、0 个包裹、1 个常用商品", diff: { presets: [{ id: p!.id, from: "amazon.co.jp", to: "Amazon.co.jp" }] } }]);
    await apply();
    expect((await db.select().from(auditLogs)).filter((l) => l.action === "names.tidy")).toHaveLength(1);
  });

  it("没确认、平台填得不对：400，什么都没改；帮手 403", async () => {
    const a = await old("amazon.co.jp", NO);
    for (const body of [{}, { apply: true, platforms: { [a.id]: " " } }, { apply: true, platforms: { [a.id]: "本地录入" } }, { apply: true, platforms: ["x"] }])
      expect((await call(db, "POST", "/api/tidy/names", body)).status).toBe(400);
    expect((await orderRow(a.id)).platform).toBe("amazon.co.jp");
    await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
      expect((await call(db, "GET", "/api/tidy/names")).status).toBe(403);
      expect((await apply()).status).toBe(403);
    });
  });
});

it("Notion 那边还是旧写法，也找得到原来那页", async () => {
  const notion = createMemoryNotionClient();
  const text = (content: string) => ({ rich_text: [{ text: { content } }] });
  const page = await notion.createPage({ databaseId: "demo", properties: { 订单号: text(NO), 购物平台: text("amazon.co.jp") } });
  expect((await notion.findPageByOrderNo({ databaseId: "demo", orderNo: NO, platform: "Amazon.co.jp" }))?.id).toBe(page.id);
  expect(await notion.findPageByOrderNo({ databaseId: "demo", orderNo: NO, platform: "Amazon.de" })).toBeNull();
});
