/** v3.7 不再重复建单：邮件、手动录入、表格导入、核实队列、改单号，单号写法不同也认得出。数据全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders } from "../../server/db/schema.ts";
import { importManualSources } from "../../server/services/mailIngest.ts";
import { resolveOrderRef } from "../../server/services/orders.ts";
import { createReviewItem } from "../../server/services/reviewItems.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const NO = "250-9200002-1000002";
/** 旧版本录的：单号没清过 */
const old = async (orderNo: string, platform = "Amazon.co.jp") => (await db.insert(orders).values({ platform, orderNo, mergeKey: `${platform}｜${orderNo}` }).returning())[0]!.id;
const all = () => db.select({ id: orders.id, orderNo: orders.orderNo, mergeKey: orders.mergeKey }).from(orders).orderBy(orders.createdAt);
const post = (body: object) => call(db, "POST", "/api/orders", { items: [{ name: "DEMO 保温杯" }], ...body });

describe("按订单号认同一单", () => {
  it.each([`订单编号 ${NO}`, `\u202b${NO}\u202c`])("旧单写的是「%s」，邮件来了并进去，不新建", async (written) => {
    const id = await old(written);
    await importManualSources(db, { items: [{ subject: `発送｜${NO}`, text: `Amazon.co.jp\n注文番号: ${NO}\n追跡番号: JD9200000201\nDHL` }], process: true });
    expect(await all()).toHaveLength(1);
    expect((await call(db, "GET", `/api/orders/${id}`)).json.order.packages.map((p: { trackingNo: string }) => p.trackingNo)).toEqual(["JD9200000201"]);
  });

  it("手动录入：存进去的单号是干净的；已经有的不再建；带 -1 的照旧能建", async () => {
    expect((await post({ platform: "Amazon.co.jp", orderNo: `订单编号 \u202b${NO}` })).status).toBe(201);
    expect(await all()).toMatchObject([{ orderNo: NO, mergeKey: `Amazon.co.jp｜${NO}` }]);
    for (const platform of ["Amazon.co.jp", "Amazon.de"]) expect((await post({ platform, orderNo: `Order # ${NO}` })).status).toBe(409);
    expect((await post({ platform: "Amazon.co.jp", orderNo: `${NO}-1` })).status).toBe(201);
    expect(await all()).toHaveLength(2);
  });

  it("旧单没清过，手动再录一次也拦得住", async () => {
    await old(`订单编号 ${NO}`);
    expect((await post({ platform: "日本亚马逊", orderNo: NO })).status).toBe(409);
    await old("订单编号：DEMO-778800", "Demo Shop");
    expect((await post({ platform: "demo shop", orderNo: "DEMO-778800" })).status).toBe(409);
    expect((await post({ platform: "Other Shop", orderNo: "DEMO-778800" })).status).toBe(201);
  });

  it("表格里两行写法不同的同一单，合成一单", async () => {
    const r = await call(db, "POST", "/api/import/table", { fileName: "demo.csv", rows: [
      { row: 2, orderNo: NO, platform: "日本亚马逊", name: "DEMO 杯子", quantity: 1, amount: "900", currency: "JPY" },
      { row: 3, orderNo: `订单编号 ${NO}`, platform: "日本亚马逊", name: "DEMO 帽子", quantity: 1, amount: "500", currency: "JPY" },
    ] });
    expect(r.json.results.map((x: { status: string }) => x.status)).toEqual(["created", "created"]);
    expect(await all()).toMatchObject([{ orderNo: NO }]);
  });

  it("表格里有看板已经有的单：不新建", async () => {
    await old(`订单编号 ${NO}`);
    await call(db, "POST", "/api/import/table", { fileName: "demo.csv", rows: [{ row: 2, orderNo: NO, platform: "日本亚马逊", name: "DEMO 杯子", quantity: 1 }] });
    expect(await all()).toHaveLength(1);
  });

  it("核实队列点「新建」：已经有这个单号就并进去；有两张时先让去合并；「拆分新建」照旧另建", async () => {
    const id = await old(`订单编号 ${NO}`);
    const item = async (trackingNo: string) => (await createReviewItem(db, { reason: "missing_keys", proposed: { orderNo: NO, platform: "Amazon.co.jp", trackingNo, carrier: "DHL", itemName: "DEMO 杯子" } } as never)) as { id: string };
    const resolve = async (trackingNo: string, body: object) => call(db, "POST", `/api/review-items/${(await item(trackingNo)).id}/resolve`, { platform: "Amazon.co.jp", ...body });
    const r = await resolve("JD9200000301", { action: "confirm_create" });
    expect(r.status, r.text).toBe(200);
    expect(await all()).toHaveLength(1);
    expect((await call(db, "GET", `/api/orders/${id}`)).json.order.packages).toHaveLength(1);

    const split = await resolve("JD9200000302", { action: "split" });
    expect(split.status, split.text).toBe(200);
    expect(await all()).toHaveLength(2);

    await old(`\u202b${NO}`);
    const two = await resolve("JD9200000303", { action: "confirm_create" });
    expect(two.status).toBeGreaterThanOrEqual(400);
    expect(two.json.message).toMatch(/2 张.*合并/);
    expect(await all()).toHaveLength(3);
  });

  it("改单号：改成别的单已有的号会拦；只是去掉前缀不拦；按干净的单号找得到旧单", async () => {
    const id = await old(`订单编号 ${NO}`);
    expect(await resolveOrderRef(db, NO)).toMatchObject({ ok: true, orderId: id });
    const other = (await post({ platform: "Amazon.co.jp", orderNo: "250-9200009-1000009" })).json.order.id as string;
    const patch = async (target: string, orderNo: string) => {
      const o = (await call(db, "GET", `/api/orders/${target}`)).json.order;
      return call(db, "PATCH", `/api/orders/${target}`, { orderNo, rowVersion: o.rowVersion });
    };
    const clash = await patch(other, NO);
    expect(clash.status).toBe(409);
    expect((await patch(id, NO)).status).toBe(200);
    expect((await db.select().from(orders).where(eq(orders.id, id)))[0]).toMatchObject({ orderNo: NO, mergeKey: `Amazon.co.jp｜${NO}` });
  });
});
