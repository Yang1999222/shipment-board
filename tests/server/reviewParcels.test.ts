/** 核实队列里人归到单上的信：信里写了包裹里装着哪几样的，和自动收进来的信一样拿来分包裹。单号、商品、信全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, orderItemAllocations, orderItems, orders, packages, reviewItems } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { settleReviews } from "../../server/services/mailIngest/reviewSweep.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { completePackage, createOrder, linkPackage } from "../../server/services/orders.ts";
import { mergeOrders } from "../../server/services/orders/merge.ts";
import { MAIL_PARCELS } from "../../server/services/orders/mailParcels.ts";
import { addFollowupLeg, openPackageLeg } from "../../server/services/packageLegs.ts";
import { createReviewItem, resolveReviewItem } from "../../server/services/reviewItems.ts";
import { deleteShipments, listTrash, restoreTrash } from "../../server/services/trash.ts";
import { call } from "./googleFake.ts";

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

async function mail(sender: string, subject: string, names: string[], track?: string, no: string | null = NO, o: { box?: string; at?: number; carrier?: string } = {}) {
  const rawText = `amazon.co.jp\n${no ? `订单编号 ${no}\n` : ""}${names.map((name) => `* ${name}\n数量: 1\n900 JPY\n`).join("\n")}\n${track ? `运单号: ${track}\n` : ""}${o.carrier ? `配送業者: ${o.carrier}\n` : ""}${o.box ? `追踪包裹\n[https://www.amazon.co.jp/progress-tracker/package?_encoding=UTF8&orderId=${NO}&packageIndex=0&shipmentId=${o.box}&vt=NOTIFICATIONS]\n` : ""}`;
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

describe("单号记到哪个包裹：和自动收进来的信一样认", () => {
  const YAMATO = "黑猫（Yamato）";
  /** 两个待填单号的包裹，人分好了：第一个装保温杯，第二个装台灯 */
  const split = async (carrier?: string) => {
    const id = await manual([]);
    const items = await db.select().from(orderItems);
    const allocations = [];
    for (const name of [CUP, LAMP]) allocations.push({ orderItemId: items.find((i) => i.name === name)!.id, packageId: (await linkPackage(db, id, { stage: "in_transit", carrier }))!.id, quantity: 1 });
    await replaceOrderAllocations(db, id, { allocations, actor: "user" });
    return id;
  };

  it.each(["link_existing", "confirm_create"] as const)("人分好的两个都在等单号：信里写的是台灯，就填进装台灯的那个（%s）", async (action) => {
    const id = await split();
    await sent(FORWARDED, LAMP, T2);
    await answer(action, action === "link_existing" ? id : undefined);
    expect([await packed(), await written()]).toEqual([[`${T2} ${LAMP} ×1`, `null ${CUP} ×1`], 0]);
  });
  it.each([["没写商品", null], ["写的商品认不出", "DEMO 单里没有的一样"]])("信里%s，说不准是哪一个：不填也不多建，请人自己填；信还在队列里", async (_, name) => {
    const id = await split();
    await mail(FORWARDED, "已发货：“DEMO”", name ? [name] : [], T2);
    const [review] = await waiting();
    const r = await resolveReviewItem(db, review!, { action: "link_existing", targetOrderId: id, actor: "user" });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("2 个包裹在等单号") });
    expect([await packed(), await waiting()]).toEqual([[`null ${CUP} ×1`, `null ${LAMP} ×1`].sort(), [review]]);
    // 人填好以后再点，就认得了
    await db.update(packages).set({ trackingNo: T2 }).where(eq(packages.id, (await db.select({ id: orderItemAllocations.packageId }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).where(eq(orderItems.name, LAMP)))[0]!.id));
    await answer("link_existing", id);
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`, `null ${CUP} ×1`]);
    expect(await db.select().from(packages)).toHaveLength(2);
  });
  it("两个等单号的承运商都和信里的不一样：是另外一个包裹，照旧新加", async () => {
    const id = await split(YAMATO);
    await mail(FORWARDED, "已发货：“DEMO”", [], T2, NO, { carrier: "佐川急便" });
    await answer("link_existing", id);
    expect((await db.select().from(packages)).map((p) => p.trackingNo).sort()).toEqual([T2, null, null].sort());
  });
  it("自动建好、装着保温杯的那个在等单号，人关联的信说的是台灯：保温杯还在原来那个里", async () => {
    const id = await manual([]);
    const at = Date.now() - 24 * 3_600_000;
    await mail(AUTO, "已发货：“DEMO”", [CUP], undefined, NO, { box: "DEMOa1", at });
    const [first] = await db.select().from(packages);
    await mail(FORWARDED, "已发货：“DEMO”", [LAMP], T2, NO, { box: "DEMOb2", at });
    await answer("link_existing", id);
    expect(await packed()).toEqual([`${T2} ${LAMP} ×1`, `null ${CUP} ×1`]);
    expect((await db.select().from(packages).where(eq(packages.id, first!.id)))[0]!.trackingNo).toBeNull();
  });
  it("包裹已经换成后一段的单号，人关联的信还写着前一段的：说的就是它，不另建", async () => {
    const id = await manual([T1]);
    const [box] = await db.select().from(packages);
    expect(await addFollowupLeg(db, box!.id, { trackingNo: "FW9600000001", carrier: "DEMO 转运" })).toMatchObject({ ok: true });
    await mail(FORWARDED, "已送达：“DEMO”", [CUP, LAMP], T1);
    expect(await answer("link_existing", id)).toMatchObject({ sideEffect: { orderId: id, packageId: box!.id } });
    // 前一段送到了，不等于到手
    expect((await db.select().from(packages)).map((p) => [p.trackingNo, p.stage])).toEqual([["FW9600000001", "in_transit"]]);
  });
});

describe("单号记到哪个包裹：别的来路", () => {
  const numbers = async () => (await db.select({ no: packages.trackingNo }).from(packages).orderBy(asc(packages.createdAt), asc(packages.id))).map((p) => p.no);
  /** 不是信：Notion、表格、手动录的 */
  const typed = async (order: string, proposed: Record<string, unknown>) => {
    const r = await createReviewItem(db, { reason: "duplicate_merge_key", proposed: { platform: "Amazon.co.jp", orderNo: NO, ...proposed }, actor: "user" });
    expect(await resolveReviewItem(db, r.id, { action: "link_existing", targetOrderId: order, actor: "user" })).toMatchObject({ ok: true });
  };

  it("转运那一段在等单号：商家另一个包裹的单号不往里填；转运的单号填进去", async () => {
    const id = await manual([]);
    const box = await linkPackage(db, id, { stage: "in_transit" });
    expect(await openPackageLeg(db, box!.id, { stage: "in_transit" })).toMatchObject({ ok: true });
    await sent(FORWARDED, LAMP, T2);
    await answer("link_existing", id);
    expect(await numbers()).toEqual([null, T2]);
    await typed(id, { package: { trackingNo: "FW9600000001" } });
    expect(await numbers()).toEqual(["FW9600000001", T2]);
  });
  it("几个等单号的包裹里都还没分东西：填哪个都一样，不多建", async () => {
    const id = await manual([]);
    for (const _ of [1, 2]) await linkPackage(db, id, { stage: "pending_ship" });
    await sent(FORWARDED, LAMP, T2);
    await answer("link_existing", id);
    expect(await numbers()).toEqual([T2, null]);
  });
  it("一次填了两个包裹、并进已有的单：单号各进各的，不看先后", async () => {
    const id = await manual([]);
    const items = await db.select().from(orderItems);
    const of = (name: string) => items.find((i) => i.name === name)!.id;
    const [a, b] = [await linkPackage(db, id, { stage: "in_transit" }), await linkPackage(db, id, { stage: "in_transit" })];
    await replaceOrderAllocations(db, id, { allocations: [{ orderItemId: of(CUP), packageId: a!.id, quantity: 1 }, { orderItemId: of(LAMP), packageId: b!.id, quantity: 1 }], actor: "user" });
    const box = (trackingNo: string, name: string) => ({ trackingNo, carrier: "", items: [{ name, quantity: 1, unitPrice: null }] });
    await typed(id, { items: [{ name: LAMP, quantity: 1 }, { name: CUP, quantity: 1 }], package: { trackingNo: T2 }, parcels: [box(T2, LAMP), box(T1, CUP)] });
    expect([await packed(), await numbers()]).toEqual([BOTH, [T1, T2]]);
  });
});

describe("重复点、撤销、回收站、合并：不多建包裹", () => {
  const at = Date.now() - 24 * 3_600_000;
  const ship = (subject: string, name = CUP as string, box = "DEMOa1") => mail(FORWARDED, `${subject}：“DEMO”`, [name], undefined, NO, { box, at });
  const link = (id: string, order: string) => resolveReviewItem(db, id, { action: "link_existing", targetOrderId: order, actor: "user" });
  const ONE = [`null ${CUP} ×1`];
  const boxes = async () => (await db.select().from(packages)).length;

  it("同一封信点两次：先后点、同时点，包裹都只有一个", async () => {
    const id = await manual([]);
    await ship("已发货");
    const [first] = await waiting();
    await link(first!, id);
    expect(await link(first!, id)).toMatchObject({ ok: true, already: true });
    await ship("配送途中");
    const [next] = await waiting();
    await Promise.all([link(next!, id), link(next!, id)]);
    expect([await packed(), await boxes()]).toEqual([ONE, 1]);
  });
  it("说同一个包裹的两封信同时点", async () => {
    const id = await manual([]);
    await ship("已发货");
    await ship("配送途中");
    await Promise.all((await waiting()).map((r) => link(r, id)));
    expect([await packed(), await boxes(), await waiting()]).toEqual([ONE, 1, []]);
  });
  it("同时点两次「新建」：只有一张单、一个包裹", async () => {
    await sent(FORWARDED, CUP, T1);
    const [review] = await waiting();
    await Promise.allSettled([1, 2].map(() => resolveReviewItem(db, review!, { action: "confirm_create", actor: "user" })));
    expect([(await db.select().from(orders)).length, await boxes()]).toEqual([1, 1]);
  });
  it("单子在回收站：点了没用，信留着；恢复以后再点，包裹只有一个；又删又恢复也一样", async () => {
    const id = await manual([]);
    const drop = async () => {
      const own = await db.select({ packageId: packages.id }).from(packages);
      expect(await deleteShipments(db, own.length ? own.map((p) => ({ orderId: id, ...p })) : [{ orderId: id }], { withBill: true, actor: "user" })).toMatchObject({ ok: true, missing: [] });
    };
    const back = async () => expect(await restoreTrash(db, (await listTrash(db)).items.map((i) => i.id), { actor: "user" })).toMatchObject({ failed: [] });
    await ship("已发货");
    await drop();
    const [review] = await waiting();
    expect(await link(review!, id)).toMatchObject({ ok: false });
    expect([await boxes(), await waiting()]).toEqual([0, [review]]);
    await back();
    await link(review!, id);
    expect([await packed(), await boxes()]).toEqual([ONE, 1]);
    await drop();
    await back();
    await ship("配送途中");
    await answer("link_existing", id);
    expect([await packed(), await boxes()]).toEqual([ONE, 1]);
  });
  it("单子合并掉了：点旧的那张没用，点留下的那张不动包裹；撤回合并，原来的分法还在", async () => {
    const twin = async (no: string, orderNo: string, tracks: string[]) => {
      const id = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: no, items: [{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }], actor: "user" })).order!.id;
      for (const trackingNo of tracks) await linkPackage(db, id, { trackingNo, stage: "in_transit" });
      await db.update(orders).set({ orderNo }).where(eq(orders.id, id));
      return id;
    };
    const a = await twin("250-9600002-1000001", NO, []);
    await ship("已发货");
    await answer("link_existing", a);
    const b = await twin("250-9600003-1000001", `订单编号 ${NO}`, [T1]);
    await ship("配送途中");
    const [review] = await waiting();
    expect(await mergeOrders(db, { keepId: b, dropIds: [a] })).toMatchObject({ ok: true });
    const before = [await packed(), await boxes(), await written()];
    expect(await link(review!, a)).toMatchObject({ ok: false });
    expect(await waiting()).toEqual([review]);
    expect(await link(review!, b)).toMatchObject({ ok: true });
    expect([await packed(), await boxes(), await written()]).toEqual(before);
    expect(await restoreTrash(db, (await listTrash(db)).items.map((i) => i.id), { actor: "user" })).toMatchObject({ failed: [] });
    await ship("正在派送");
    await link((await waiting())[0]!, a);
    expect([await packed(), await boxes()]).toEqual([ONE, 2]);
  });
});

describe("信里有亚马逊的包裹编号：先听编号的", () => {
  const at = Date.now() - 24 * 3_600_000;
  /** 第 `box` 个包裹的信；`o`：信里写的单号、承运商 */
  const tell = (sender: string, subject: string, names: string[], box: string, o: { no?: string; carrier?: string } = {}) => mail(sender, `${subject}：“DEMO”`, names, o.no, NO, { box, at, carrier: o.carrier });
  /** 每个包裹：单号、里面是什么 */
  const seen = async () => {
    const inside = await db.select({ id: orderItemAllocations.packageId, name: orderItems.name }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId));
    return (await db.select().from(packages).orderBy(asc(packages.createdAt), asc(packages.id))).map((p) => [p.trackingNo, ...inside.filter((i) => i.id === p.id).map((i) => i.name)]);
  };
  /** 照信建好两个，都在等单号 */
  const two = async (names: [string, string] = [CUP, LAMP]) => {
    await mail(AUTO, "已订购：“DEMO”", [...names]);
    await tell(AUTO, "已发货", [names[0]], "DEMOa1");
    await tell(AUTO, "已发货", [names[1]], "DEMOb2");
    expect(await seen()).toEqual([[null, names[0]], [null, names[1]]]);
    return theOrder();
  };

  it("信里没列商品：照编号填进第二个", async () => {
    const id = await two();
    await tell(FORWARDED, "配送途中", [], "DEMOb2", { no: T2 });
    await answer("link_existing", id);
    expect(await seen()).toEqual([[null, CUP], [T2, LAMP]]);
  });
  it("只有一个在等单号，信说的是另一个包裹：不往里填，另建", async () => {
    await confirm();
    await tell(AUTO, "已发货", [CUP], "DEMOa1");
    await tell(FORWARDED, "配送途中", [], "DEMOb2", { no: T2 });
    await answer("link_existing", await theOrder());
    expect((await seen()).map(([no]) => no)).toEqual([null, T2]);
  });
  it("编号说的那个包裹删掉了、签收了：不填进别的，也不建回来，说清楚为什么", async () => {
    const id = await two();
    const [first, second] = await db.select().from(packages).orderBy(asc(packages.createdAt), asc(packages.id));
    await completePackage(db, first!.id);
    await tell(FORWARDED, "已送达", [CUP], "DEMOa1", { no: T1 });
    expect(await answer("link_existing", id)).toMatchObject({ said: expect.stringContaining(`单号 ${T1} 没有填：它说的包裹已经签收了，或者填着别的快递`) });
    expect(await seen()).toEqual([[null, CUP], [null, LAMP]]);
    await db.delete(packages).where(eq(packages.id, second!.id));
    await tell(FORWARDED, "配送途中", [LAMP], "DEMOb2", { no: T2 });
    expect(await answer("link_existing", id)).toMatchObject({ said: expect.stringContaining(`单号 ${T2} 没有填：它说的包裹已经删掉或者取消了`) });
    expect(await seen()).toEqual([[null, CUP]]);
  });
  it("认不出编号说的是哪个，也看不出商品：请人自己填，信留着", async () => {
    const id = await manual([]);
    const items = await db.select().from(orderItems);
    const boxes = [await linkPackage(db, id, { stage: "in_transit" }), await linkPackage(db, id, { stage: "in_transit" })];
    await replaceOrderAllocations(db, id, { allocations: items.map((i, k) => ({ orderItemId: i.id, packageId: boxes[k]!.id, quantity: 1 })), actor: "user" });
    await tell(AUTO, "已发货", [CUP], "DEMOa1");
    await tell(FORWARDED, "配送途中", [], "DEMOb2", { no: T2 });
    const [review] = await waiting();
    expect(await resolveReviewItem(db, review!, { action: "link_existing", targetOrderId: id, actor: "user" })).toMatchObject({ ok: false, message: expect.stringContaining("2 个包裹在等单号") });
    expect([(await seen()).map(([no]) => no), await waiting()]).toEqual([[null, null], [review]]);
  });
  it("只写了承运商、没写单号：那个包裹已经在单上，不另外添", async () => {
    await confirm();
    await tell(AUTO, "已发货", [CUP], "DEMOa1", { no: T1, carrier: "ヤマト運輸" });
    await tell(FORWARDED, "配送途中", [CUP], "DEMOa1", { carrier: "佐川急便" });
    await answer("link_existing", await theOrder());
    expect(await seen()).toEqual([[T1, CUP]]);
  });
  it("两个包裹都没单号、都带运费：单号填进对的那个，运费还是各一份", async () => {
    const parcel = (name: string, amount: string) => ({ items: [{ name, quantity: 1 }], fee: { amount } });
    expect((await call(db, "POST", "/api/orders", { platform: "Amazon.co.jp", currency: "CNY", orderNo: NO, parcels: [parcel(CUP, "30"), parcel(LAMP, "50")] })).status).toBe(201);
    await tell(AUTO, "已发货", [CUP], "DEMOa1");
    await tell(AUTO, "已发货", [LAMP], "DEMOb2");
    // 信里没列商品：看同一个编号以前的信
    await tell(FORWARDED, "配送途中", [], "DEMOb2", { no: T2 });
    await answer("link_existing", await theOrder());
    expect(await seen()).toEqual([[null, CUP], [T2, LAMP]]);
    const fees = await db.select({ no: packages.trackingNo, kind: costEntries.kind, amount: costEntries.amount }).from(costEntries).innerJoin(packages, eq(packages.id, costEntries.scopeId));
    expect(fees.map((f) => [f.no, f.kind, Number(f.amount)]).sort((a, b) => Number(a[2]) - Number(b[2]))).toEqual([[null, "forwarding_fee", 30], [T2, "forwarding_fee", 50]]);
  });
});
