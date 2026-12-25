/**
 * 核实队列：信说的是哪一单，要人点了才动（v3.7.1）。
 * 取消信点「确认采用」，以前会不声不响取消整号那张；「关联已有」空着点，取消的是列在第一的那张。单号、商品名都是编的。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, orders, packages, reviewItems } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { settleReviews } from "../../server/services/mailIngest/reviewSweep.ts";
import { createOrder } from "../../server/services/orders.ts";
import type { ReviewChoice } from "../../server/services/reviewChoices.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: { close: () => Promise<void> };
let n = 0;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => {
  vi.unstubAllEnvs();
  return client.close();
});

const NO = "250-9600011-1000011";
const [CUP, LAMP] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"] as const;
const T1 = "JD9600000011";
type Line = [name: string, quantity: number];

async function letter(subject: string, body: string) {
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `w${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject, sender: "auto-confirm@amazon.co.jp", rawText: body });
  return (await processSourceRecord(db, r.record.id)) as { action: string; reviewItemId?: string };
}
const cancelAll = () => letter(`您的订单已取消 ${NO}`, `Amazon.co.jp\n您的订单已取消，不会扣款。\n订单编号 ${NO}\n`);
const cancelSome = (name: string, q = 1) => letter(`已取消：“${name}”`, `Amazon.co.jp\n订单编号 ${NO}\n* ${name}\n数量: ${q}\n900 JPY\n`);
const add = async (orderNo: string, ...items: Line[]) => ((await createOrder(db, { platform: "Amazon.co.jp", orderNo, items: items.map(([name, quantity]) => ({ name, quantity })), actor: "user" })).order as { id: string }).id;
const states = async () => Object.fromEntries((await db.select().from(orders)).map((o) => [o.orderNo!.replace(NO, "号"), o.status]));
const waiting = async () => ((await call(db, "GET", "/api/review-items")).json as { reviewItems: { id: string; reason: string; choices: ReviewChoice[] }[] }).reviewItems;
const answer = async (body: object) => {
  const [item] = await waiting();
  const r = await call(db, "POST", `/api/review-items/${item!.id}/resolve`, body);
  return { status: r.status, said: r.json.said as string | undefined, message: r.json.message as string | undefined, untouched: r.json.sideEffect?.untouched as boolean | undefined };
};

describe("取消信认不出是哪张", () => {
  it.each([
    ["确认采用", { action: "confirm_create" }],
    ["拆分新建", { action: "split" }],
    ["关联已有，没说是哪张", { action: "link_existing" }],
    ["关联已有，填的就是信里那个号", { action: "link_existing", targetOrderId: NO }],
  ])("%s：一张都不动，这一条留着，说清楚有 2 张", async (_n, body) => {
    await add(NO, [CUP, 1]);
    await add(`${NO}-2`, [LAMP, 1]);
    expect((await cancelAll()).action).toBe("review_enqueued");
    const r = await answer(body);
    expect([r.status, r.message]).toEqual([400, expect.stringContaining("2 张")]);
    expect(await states()).toEqual({ 号: "待发货", "号-2": "待发货" });
    expect(await waiting()).toHaveLength(1);
  });

  it("列出每一张的商品和状态，取消了的也列；点了哪张只取消哪张，写明取消的是哪张", async () => {
    const [a, b] = [await add(NO, [CUP, 1]), await add(`${NO}-2`, [LAMP, 2])];
    const c = await add(`${NO}-3`, [CUP, 1]);
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, c));
    await cancelAll();
    const [item] = await waiting();
    expect(item!.choices.map((x) => [x.orderId, x.name, x.status, x.goods]).sort()).toEqual([[a, NO, "待发货", [`${CUP} ×1`]], [b, `${NO}-2`, "待发货", [`${LAMP} ×2`]], [c, `${NO}-3`, "已取消", [`${CUP} ×1`]]].sort());
    expect(await answer({ action: "link_existing", targetOrderId: b })).toMatchObject({ status: 200, said: `已取消 ${NO}-2`, untouched: false });
    expect(await states()).toEqual({ 号: "待发货", "号-2": "已取消", "号-3": "已取消" });
    expect(await waiting()).toEqual([]);
  });

  it("自己填「号-2」：说得清是哪张，照办", async () => {
    await add(NO, [CUP, 1]);
    await add(`${NO}-2`, [LAMP, 1]);
    await cancelAll();
    expect(await answer({ action: "link_existing", targetOrderId: `${NO}-2` })).toMatchObject({ status: 200, said: `已取消 ${NO}-2` });
    expect(await states()).toEqual({ 号: "待发货", "号-2": "已取消" });
  });

  it("收起：看板不动", async () => {
    await add(NO, [CUP, 1]);
    await add(`${NO}-2`, [LAMP, 1]);
    await cancelAll();
    expect((await answer({ action: "ignore" })).status).toBe(200);
    expect([await states(), await waiting()]).toEqual([{ 号: "待发货", "号-2": "待发货" }, []]);
  });
});

describe("取消信的其他几种", () => {
  it("只有拆开记的「号-2」：不新建，点了才取消", async () => {
    const b = await add(`${NO}-2`, [LAMP, 1]);
    await cancelAll();
    const [item] = await waiting();
    expect([item!.reason, item!.choices.map((c) => c.orderId)]).toEqual(["split_parts_only", [b]]);
    for (const action of ["confirm_create", "split"]) expect((await answer({ action })).status).toBe(400);
    expect(await states()).toEqual({ "号-2": "待发货" });
    expect((await answer({ action: "link_existing", targetOrderId: b })).said).toBe(`已取消 ${NO}-2`);
  });

  it("发件人不在白名单，入队时只记了整号那张：「号-2」也列出来，不说清楚一样不动", async () => {
    const [a, b] = [await add(NO, [CUP, 1]), await add(`${NO}-2`, [LAMP, 1])];
    vi.stubEnv("MAIL_TRUSTED_SENDERS", "example.com");
    await cancelAll();
    const [item] = await waiting();
    expect([item!.reason, item!.choices.map((c) => c.orderId).sort()]).toEqual(["untrusted_sender", [a, b].sort()]);
    expect((await answer({ action: "confirm_create" })).status).toBe(400);
    expect(await states()).toEqual({ 号: "待发货", "号-2": "待发货" });
  });

  it("看板里没有这一单：不建一张已取消的，说清楚没找到", async () => {
    vi.stubEnv("MAIL_TRUSTED_SENDERS", "example.com");
    await cancelAll();
    expect(await answer({ action: "confirm_create" })).toMatchObject({ status: 400, message: expect.stringContaining("没找到") });
    expect(await states()).toEqual({});
  });

  it("只取消一样、包裹已经发出、原来就取消了的：各说各的结果", async () => {
    const [a, b] = [await add(NO, [CUP, 1], [LAMP, 1]), await add(`${NO}-2`, [CUP, 1])];
    await cancelSome(CUP);
    expect(await answer({ action: "link_existing", targetOrderId: a })).toMatchObject({ said: `${NO} 里的「${CUP}」已取消`, untouched: false });

    const [p] = await db.insert(packages).values({ trackingNo: T1, carrier: "京东", stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: b, packageId: p!.id });
    await cancelAll();
    const sent = await answer({ action: "link_existing", targetOrderId: b });
    expect(sent).toMatchObject({ status: 200, untouched: true });
    expect(sent.said).toMatch(new RegExp(`^${NO}-2：.*已经发出，没有动$`));

    await cancelAll();
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, a));
    expect(await answer({ action: "link_existing", targetOrderId: a })).toMatchObject({ untouched: true, said: `${NO} 原来就是已取消的，没有再改` });
  });

  it("「有运单号的全部建单」：取消信不建单，留着", async () => {
    await db.insert(reviewItems).values([
      { reason: "missing_keys", proposed: { status: "已取消", platform: "Amazon.co.jp", package: { trackingNo: T1, carrier: "京东" } } },
      { reason: "missing_keys", proposed: { status: "运输中", platform: "Amazon.co.jp", package: { trackingNo: "JD9600000012", carrier: "京东" } } },
    ]);
    expect((await call(db, "POST", "/api/review-items/confirm-tracking", {})).json).toMatchObject({ created: 1, failed: 0 });
    expect([(await db.select().from(orders)).map((o) => o.orderNo), (await waiting()).length]).toEqual([["JD9600000012"], 1]);
  });
});

it("发货信认不出是哪张：点了哪张，单号就记到哪张，提示写明", async () => {
  await add(NO, [CUP, 1]);
  const b = await add(`${NO}-2`, [CUP, 1]);
  await db.insert(reviewItems).values({ reason: "same_order_unclear", candidates: [{ id: b }], proposed: { status: "运输中", platform: "Amazon.co.jp", orderNo: NO, package: { trackingNo: T1, carrier: "京东" } } });
  expect((await waiting())[0]!.choices.map((c) => c.name).sort()).toEqual([NO, `${NO}-2`]);
  expect((await answer({ action: "link_existing", targetOrderId: b })).said).toBe(`${T1} 已记到 ${NO}-2`);
  expect(await db.select().from(orderPackages)).toMatchObject([{ orderId: b }]);
});

it("取消信只写了快递单号，那一箱装着两单：不自动收，两单都列出来", async () => {
  const ids = [await add(NO, [CUP, 1]), await add("250-9600012-1000012", [LAMP, 1])];
  const [p] = await db.insert(packages).values({ trackingNo: T1, carrier: "京东", stage: "pending_ship" }).returning();
  await db.insert(orderPackages).values(ids.map((orderId) => ({ orderId, packageId: p!.id })));
  const mail = await upsertSourceRecord(db, { source: "qq_mail", externalId: "s1", receivedAt: new Date(), subject: "已取消", sender: "a@example.com", rawText: "DEMO" });
  await db.insert(reviewItems).values({ reason: "missing_keys", sourceRecordId: mail.record.id, proposed: { status: "已取消", platform: "邮件导入", package: { trackingNo: T1, carrier: "京东" } } });
  expect(await settleReviews(db)).toBe(0);
  expect((await waiting())[0]!.choices.map((c) => c.orderId).sort()).toEqual([...ids].sort());
  expect((await answer({ action: "confirm_create" })).status).toBe(400);
  expect(Object.values(await states())).toEqual(["待发货", "待发货"]);
});
