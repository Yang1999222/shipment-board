/** 核实队列里人归到单上的信：信里写了包裹里装着哪几样的，和自动收进来的信一样拿来分包裹。单号、商品、信全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItemAllocations, orderItems, orders, packages, reviewItems } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { settleReviews } from "../../server/services/mailIngest/reviewSweep.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { completePackage, createOrder, linkPackage } from "../../server/services/orders.ts";
import { MAIL_PARCELS } from "../../server/services/orders/mailParcels.ts";
import { resolveReviewItem } from "../../server/services/reviewItems.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  vi.stubEnv("FX_REFRESH", "0");
  vi.stubEnv("MAIL_TRUSTED_SENDERS", "amazon.co.jp");
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, consolidations, cost_entries, stock_units, review_items, tasks CASCADE"));

const NO = "250-9600001-1000001";
const [CUP, LAMP, BOX] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"] as const;
const [T1, T2] = ["JD9600000001", "JD9600000002"] as const;
/** 名单里的发件人自动收进来；别人转发的进核实队列 */
const [AUTO, FORWARDED] = ["shipment-tracking@amazon.co.jp", "demo@example.com"] as const;

async function mail(sender: string, subject: string, names: string[], track?: string, no: string | null = NO, o: { box?: string; at?: number } = {}) {
  const rawText = `amazon.co.jp\n${no ? `订单编号 ${no}\n` : ""}${names.map((name) => `* ${name}\n数量: 1\n900 JPY\n`).join("\n")}\n${track ? `运单号: ${track}\n` : ""}${o.box ? `追踪包裹\n[https://www.amazon.co.jp/progress-tracker/package?_encoding=UTF8&orderId=${NO}&packageIndex=0&shipmentId=${o.box}&vt=NOTIFICATIONS]\n` : ""}`;
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `r${++n}`, receivedAt: new Date((o.at ?? Date.UTC(2026, 11, 5)) + n * 60_000), subject, sender, rawText });
  const done = await processSourceRecord(db, r.record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
}
const confirm = () => mail(AUTO, "已订购：“DEMO”", [CUP, LAMP]);
const sent = (sender: string, name: string, track: string, no?: string | null) => mail(sender, "已发货：“DEMO”", [name], track, no);
const waiting = async () => (await db.select().from(reviewItems).where(eq(reviewItems.status, "open"))).map((r) => r.id);
const theOrder = async () => (await db.select().from(orders).where(eq(orders.orderNo, NO)))[0]!.id;
/** 队列里等着的那一条，点下去 */
async function answer(action: "link_existing" | "confirm_create" | "ignore", targetOrderId?: string) {
  const [id, ...more] = await waiting();
  expect([Boolean(id), more]).toEqual([true, []]);
  const r = await resolveReviewItem(db, id!, { action, targetOrderId, actor: "user" });
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  return r;
}
const packed = async () => (await db.select({ name: orderItems.name, no: packages.trackingNo, q: orderItemAllocations.quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).innerJoin(packages, eq(packages.id, orderItemAllocations.packageId))).map((r) => `${r.no} ${r.name} ×${r.q}`).sort();
const written = async () => (await db.select().from(auditLogs).where(eq(auditLogs.action, MAIL_PARCELS))).length;
const BOTH = [`${T1} ${CUP} ×1`, `${T2} ${LAMP} ×1`];
const manual = async (tracks: string[]) => {
  const id = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }], actor: "user" })).order!.id;
  for (const trackingNo of tracks) await linkPackage(db, id, { trackingNo, stage: "in_transit" });
  return id;
};

describe("点了「关联」", () => {
  it("第二个包裹的信是人关联的：两个包裹都分好", async () => {
    await confirm();
    await sent(AUTO, CUP, T1);
    await sent(FORWARDED, LAMP, T2);
    expect([await packed(), await written()]).toEqual([[BOTH[0]], 1]);
    await answer("link_existing", await theOrder());
    expect([await packed(), await written()]).toEqual([BOTH, 2]);
  });
  it("第一封是人关联的，第二封自动收：人关联的那封也算", async () => {
    await mail(AUTO, "已订购：“DEMO”", [CUP, LAMP, BOX]);
    await sent(FORWARDED, CUP, T1);
    await answer("link_existing", await theOrder());
    // 另外两样还没发，不算在它里面
    expect(await packed()).toEqual([BOTH[0]]);
    await sent(AUTO, LAMP, T2);
    expect(await packed()).toEqual(BOTH);
  });
  it("两封都是人关联到手动录的单上", async () => {
    const id = await manual([]);
    await sent(FORWARDED, LAMP, T2);
    await answer("link_existing", id);
    await sent(FORWARDED, CUP, T1);
    await answer("link_existing", id);
    expect(await packed()).toEqual(BOTH);
  });
  it("信里没有单号、只有亚马逊自己的包裹编号：先建好等填单号；同一个包裹的下一封信不多建", async () => {
    // 太旧的信不建包裹，日子照今天往前算
    const at = Date.now() - 24 * 3_600_000;
    const tell = (sender: string, subject: string, name: string, box: string) => mail(sender, subject, [name], undefined, NO, { box, at });
    const id = await manual([]);
    await tell(FORWARDED, "已发货：“DEMO”", CUP, "DEMOa1");
    await answer("link_existing", id);
    expect(await packed()).toEqual([`null ${CUP} ×1`]);
    await tell(AUTO, "配送途中：“DEMO”", CUP, "DEMOa1");
    await tell(AUTO, "已发货：“DEMO”", LAMP, "DEMOb2");
    expect(await packed()).toEqual([`null ${CUP} ×1`, `null ${LAMP} ×1`]);
    expect(await db.select().from(packages)).toHaveLength(2);
  });
  it("自己分过包裹的单，一样都不动", async () => {
    const id = await manual([T1, T2]);
    const items = await db.select().from(orderItems);
    const box = (await db.select().from(packages).where(eq(packages.trackingNo, T1)))[0]!;
    await replaceOrderAllocations(db, id, { allocations: items.map((i) => ({ orderItemId: i.id, packageId: box.id, quantity: 1 })), actor: "user" });
    const mine = await packed();
    expect(mine).toEqual([`${T1} ${CUP} ×1`, `${T1} ${LAMP} ×1`].sort());
    await sent(FORWARDED, LAMP, T2);
    await answer("link_existing", id);
    expect([await packed(), await written()]).toEqual([mine, 0]);
  });
  it("人关联的信说还有一个包裹、里面是什么又认不出：先到的签收了，不当成整单都到了", async () => {
    const at = Date.now() - 24 * 3_600_000;
    const id = await manual([T1]);
    await mail(AUTO, "已发货：“DEMO”", [CUP], T1, NO, { box: "DEMOa1", at });
    await mail(FORWARDED, "已发货：“DEMO”", ["DEMO 单里没有的一样"], undefined, NO, { box: "DEMOb2", at });
    await answer("link_existing", id);
    const [box, ...more] = await db.select().from(packages);
    expect(more).toEqual([]);
    expect(await completePackage(db, box!.id)).toMatchObject({ ok: true });
    expect((await db.select().from(orders).where(eq(orders.id, id)))[0]!.status).toBe("部分签收");
  });
  it("关联的是退货信：里面的商品和单号不拿来分", async () => {
    const id = await manual([T1, T2]);
    await mail(FORWARDED, "您的退货已送达：“DEMO”", [LAMP], T2);
    for (const r of await waiting()) await resolveReviewItem(db, r, { action: "link_existing", targetOrderId: id, actor: "user" });
    expect([await packed(), await written()]).toEqual([[], 0]);
  });
});

describe("点了别的", () => {
  it("点「新建」、但单已经在看板里：并进去，也照样分", async () => {
    await confirm();
    await sent(AUTO, CUP, T1);
    await sent(FORWARDED, LAMP, T2);
    expect(await answer("confirm_create")).toMatchObject({ merged: true });
    expect(await packed()).toEqual(BOTH);
  });
  it("点「新建」、单号已经挂在单上、信里没写订单号", async () => {
    await manual([T1, T2]);
    await sent(FORWARDED, LAMP, T2, null);
    expect(await answer("confirm_create")).toMatchObject({ merged: true });
    // 只知道台灯在第二个里；第一个里剩下的只可能是保温杯
    expect(await packed()).toEqual(BOTH);
  });
  it("真的新建了一单：新建时那封信也算，后来补录的东西不会当成在它那个包裹里", async () => {
    await sent(FORWARDED, CUP, T1);
    await answer("confirm_create");
    await db.insert(orderItems).values([{ orderId: await theOrder(), name: LAMP, quantity: 1 }, { orderId: await theOrder(), name: BOX, quantity: 1 }]);
    await sent(AUTO, LAMP, T2);
    expect(await packed()).toEqual(BOTH);
  });
  it("点「忽略」的信不算", async () => {
    await manual([T1, T2]);
    await sent(FORWARDED, LAMP, T2);
    await answer("ignore");
    expect([await packed(), await written()]).toEqual([[], 0]);
  });
  it("排队以后单号才挂上、系统自己收掉的信，也照样分", async () => {
    await sent(AUTO, LAMP, T2, null);
    if (!(await waiting()).length) return expect.fail("没进核实队列");
    await manual([T1, T2]);
    expect(await settleReviews(db)).toBe(1);
    expect(await packed()).toEqual(BOTH);
  });
});
