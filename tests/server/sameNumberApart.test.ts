/** 同一个订单号有几张单时：核实队列点「新建」不替人选；说过「不是重复的」能改平台。数据全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orderPackages, orders, reviewItems, sourceRecords } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest.ts";
import { createOrder } from "../../server/services/orders.ts";
import { call } from "./googleFake.ts";

const NO = "250-9310001-1000001";
const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

async function order(o: { no?: string; platform?: string; name?: string } = {}) {
  const [platform, orderNo] = [o.platform ?? "Amazon.co.jp", o.no ?? NO];
  const [row] = await db.insert(orders).values({ platform, orderNo, mergeKey: `${platform}｜${orderNo}`, status: "待发货" }).returning();
  await db.insert(orderItems).values({ orderId: row!.id, name: o.name ?? CUP, quantity: 1 });
  return row!.id;
}
const one = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;

describe("核实队列点「新建」", () => {
  /** 一封两样都写的发货信，认不出是哪张的 */
  async function unclear() {
    const items = [CUP, LAMP].flatMap((name) => ["", `* ${name}`, "数量: 1", "1,000 JPY"]);
    const [row] = await db.insert(sourceRecords).values({ source: "qq_mail", externalId: "a", dedupeKey: "a", receivedAt: new Date(Date.UTC(2026, 11, 5)), sender: "auto-confirm@amazon.co.jp", subject: `発送のお知らせ｜${NO}`, rawText: ["Amazon.co.jp", `注文番号: ${NO}`, "発送", "追跡番号: JD9310000001", "配送業者: 京东", ...items, "", "合計: JPY 2000"].join("\n"), classification: "order", processStatus: "pending" }).returning();
    expect(await processSourceRecord(db, row!.id)).toMatchObject({ ok: true, action: "review_enqueued" });
    return (await db.select().from(reviewItems))[0]!;
  }
  const resolve = (id: string, body: object) => call(db, "POST", `/api/review-items/${id}/resolve`, body);

  it("同号有两张：不挂到合并键对得上的那张，说清楚有 2 张；自己挑一张可以挂", async () => {
    await order({ name: CUP });
    const lamp = await order({ no: `订单编号 ${NO}`, name: LAMP });
    const q = await unclear();
    expect(q.reason).toBe("same_order_unclear");
    expect((await resolve(q.id, { action: "confirm_create" })).json).toMatchObject({ ok: false, message: expect.stringContaining("2 张") });
    expect(await db.select().from(orderPackages)).toEqual([]);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect((await resolve(q.id, { action: "link_existing", targetOrderId: lamp })).json).toMatchObject({ ok: true });
    expect(await db.select().from(orderPackages)).toMatchObject([{ orderId: lamp }]);
  });

  it("只有一张：照旧并进去，不再建一单", async () => {
    const cup = await order();
    const [q] = await db.insert(reviewItems).values({ reason: "missing_keys", proposed: { platform: "Amazon.co.jp", orderNo: NO, package: { trackingNo: "JD9310000002", carrier: "京东" } } }).returning();
    expect((await resolve(q!.id, { action: "confirm_create" })).json).toMatchObject({ ok: true });
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(orderPackages)).toMatchObject([{ orderId: cup }]);
  });

  it("手动建单不变：合并键对上的那张当重复的报", async () => {
    const cup = await order();
    await order({ no: `订单编号 ${NO}`, name: LAMP });
    expect(await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO })).toMatchObject({ conflict: "duplicate_merge_key", existing: { id: cup } });
  });
});

describe("在订单详情里把「本地录入」改成真的平台", () => {
  const platform = (id: string) => call(db, "PATCH", `/api/orders/${id}`, { platform: "Amazon.co.jp" });
  const keep = async (...orderIds: string[]) => expect((await call(db, "POST", "/api/orders/duplicates/keep", { orderIds })).status).toBe(200);

  it("说过「不是重复的」：能改；合并键撞了先不换，另一张不受影响", async () => {
    const a = await order();
    const b = await order({ platform: "本地录入", name: LAMP });
    await keep(a, b);
    const r = await platform(b);
    expect(r.status, r.text).toBe(200);
    expect(await one(b)).toMatchObject({ platform: "Amazon.co.jp", mergeKey: `本地录入｜${NO}` });
    expect(await one(a)).toMatchObject({ platform: "Amazon.co.jp", mergeKey: `Amazon.co.jp｜${NO}` });
  });

  it("没说过的照旧拦住", async () => {
    await order();
    const b = await order({ platform: "本地录入", name: LAMP });
    expect((await platform(b)).status).toBe(409);
    expect((await one(b)).platform).toBe("本地录入");
  });

  it("后来又多出一张、没说过的：拦住", async () => {
    const a = await order();
    const b = await order({ platform: "本地录入", name: LAMP });
    await keep(a, b);
    await order({ no: `订单编号 ${NO}`, name: "DEMO 新来的" });
    expect((await platform(b)).status).toBe(409);
  });
});
