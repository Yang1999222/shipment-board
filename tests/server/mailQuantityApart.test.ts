/** 来信改件数时，哪些不该数、哪些该另算一样。单号、金额、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { MailFix } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orders } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { splitOrders } from "../../server/services/orders/splitOrders.ts";
import { createOrder, patchOrderFields } from "../../server/services/orders.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const [NO, NO2] = ["250-9500001-1000001", "250-9500002-1000002"];
const [CUP, BLUE, BOX] = ["DEMO 保温杯 480ml", "DEMO 保温杯 480ml 蓝色", "DEMO 收纳盒 大号 3 层"];
const [T1, T2] = ["JD9500000001", "JD9500000002"];
type Line = [name: string, quantity: number, price?: string];

async function mail(subject: string, no: string, lines: Line[], track?: string) {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `q${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject, sender: "shipment-tracking@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${no}\n${lines.map(([name, q, price = "900 JPY"]) => `* ${name}\n数量: ${q}\n${price}\n`).join("\n")}\n${track ? `运单号: ${track}\n` : ""}`,
  });
  if (!r.inserted) throw new Error("没存进去");
  const done = await processSourceRecord(db, r.record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
}
const ship = (track: string, ...lines: Line[]) => mail(`已发货：“${lines[0]![0]}”`, NO, lines, track);
const confirm = (no: string, ...lines: Line[]) => mail(`已订购：“${lines[0]![0]}”`, no, lines);
const manual = async (o: { orderNo: string; accountKey?: string }, name: string, trackingNo?: string) => {
  const r = await createOrder(db, { platform: "Amazon.co.jp", ...o, items: [{ name, quantity: 1 }], ...(trackingNo ? { package: { carrier: "京东", trackingNo, stage: "in_transit" as const } } : {}), actor: "user" });
  return (r.order as { id: string }).id;
};
/** 每张单各有什么 */
const board = async () => {
  const items = await db.select({ no: orders.orderNo, account: orders.accountKey, name: orderItems.name, q: orderItems.quantity }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId));
  return items.map((i) => `${i.account ? "拆分 " : ""}${i.no} ${i.name}×${i.q}`).sort();
};
const first = async () => (await db.select().from(orders).where(eq(orders.orderNo, NO)))[0]!.id;
const fixes = async () => ((await call(db, "GET", "/api/stock/mail-check")).json as { fixes: MailFix[] }).fixes.flatMap((f) => f.lines.map((l) => `${l.name} ${l.from}→${l.to}`));

describe("第二个包裹已经单独记成一张单", () => {
  const APART = [["手动录成「-2」的单", { orderNo: `${NO}-2` }, `${NO}-2`], ["核实队列里拆分新建的单", { orderNo: NO, accountKey: "review|split|demo0001" }, `拆分 ${NO}`]] as const;

  it.each(APART)("%s，它的发货信来了：不再加到原来那张，「按邮件核对」也不叫人加", async (_, split, shown) => {
    await ship(T1, [CUP, 1]);
    await manual(split, CUP, T2);
    await ship(T2, [CUP, 1]);
    expect(await board()).toEqual([`${NO} ${CUP}×1`, `${shown} ${CUP}×1`].sort());
    expect(await fixes()).toEqual([]);
    await mail(`已送达：“${CUP}”`, NO, [[CUP, 1]], T2);
    expect(await board()).toEqual([`${NO} ${CUP}×1`, `${shown} ${CUP}×1`].sort());
  });

  it.each(APART)("%s，里面是另一样：原来那张不多一行，商品名也不变", async (_, split, shown) => {
    await ship(T1, [CUP, 1]);
    await manual(split, BOX, T2);
    await ship(T2, [BOX, 1]);
    expect(await board()).toEqual([`${NO} ${CUP}×1`, `${shown} ${BOX}×1`].sort());
    expect(await fixes()).toEqual([]);
  });

  it.each([[CUP, "一样的商品"], [BOX, "另一样商品"]])("同号的两张说过「不是重复的」，第二个包裹在另一张上（%s，%s）：来信不加到原来那张", async (name) => {
    await ship(T1, [CUP, 1]);
    const other = await manual({ orderNo: `${NO}-9` }, name, T2);
    await db.update(orders).set({ orderNo: NO, mergeKey: `demo｜${NO}` }).where(eq(orders.id, other));
    const all = (await db.select({ id: orders.id }).from(orders)).map((o) => o.id);
    expect((await call(db, "POST", "/api/orders/duplicates/keep", { orderIds: all })).status).toBe(200);
    const mine = all.find((id) => id !== other)!;
    // 单独看「哪些信能数」：另一张上的包裹不数，自己的照数
    const split = await splitOrders(db, [mine]);
    expect([split.holds(mine, T2), split.holds(mine, T1)]).toEqual([true, false]);
    await ship(T2, [name, 1]);
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, mine));
    expect(items.map((i) => `${i.name}×${i.quantity}`)).toEqual([`${CUP}×1`]);
    expect(await fixes()).toEqual([]);
  });

  it("两封信都加过了才去单独记：「按邮件核对」提示改回 1 件", async () => {
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    expect(await board()).toEqual([`${NO} ${CUP}×2`]);
    await manual({ orderNo: `${NO}-2` }, CUP, T2);
    expect(await fixes()).toEqual([`${CUP} 2→1`]);
  });

  it("单独记的那张取消了：这个包裹还算原来那张的", async () => {
    await ship(T1, [CUP, 1]);
    const gone = await manual({ orderNo: `${NO}-2` }, CUP, T2);
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, gone));
    await ship(T2, [CUP, 1]);
    expect(await board()).toContain(`${NO} ${CUP}×2`);
  });

  it("有确认信的：它写的是整单，不把单独记走的那件加回来，也不多加一行", async () => {
    await ship(T1, [CUP, 1]);
    await manual({ orderNo: `${NO}-2` }, CUP, T2);
    await confirm(NO, [CUP, 2], [BOX, 1]);
    expect(await board()).toEqual([`${NO} ${CUP}×1`, `${NO}-2 ${CUP}×1`]);
    expect(await fixes()).toEqual([]);
  });

  it("两个不同的订单合装一箱：照样加", async () => {
    await ship(T1, [CUP, 1]);
    await manual({ orderNo: NO2 }, BOX, T2);
    await ship(T2, [CUP, 1]);
    expect(await board()).toEqual([`${NO} ${CUP}×2`, `${NO2} ${BOX}×1`]);
    expect(await fixes()).toEqual([]);
  });
});

describe("一单两样分开发", () => {
  it.each([[CUP, BOX], [BOX, CUP]])("没有确认信：先到「%s」1 件，再到「%s」3 件，两样都在", async (a, b) => {
    await ship(T1, [a, 1]);
    await ship(T2, [b, 3]);
    expect(await board()).toEqual([`${NO} ${a}×1`, `${NO} ${b}×3`].sort());
    expect(await fixes()).toEqual([]);
  });

  it("信里没写单价的，不自动加，也不改原来的名字；「按邮件核对」列出来", async () => {
    await ship(T1, [CUP, 1]);
    await ship(T2, [BOX, 3, ""]);
    expect(await board()).toEqual([`${NO} ${CUP}×1`]);
    // 打开详情会从信里补全商品名，也不能盖掉
    await call(db, "GET", `/api/orders/${await first()}`);
    expect(await board()).toEqual([`${NO} ${CUP}×1`]);
    expect(await fixes()).toEqual([`${BOX} null→3`]);
  });

  it("手动录的单自己起了短名字：来信不多加一行", async () => {
    await manual({ orderNo: NO }, "杯子");
    await ship(T1, [CUP, 1]);
    await ship(T2, [CUP, 1]);
    const items = await db.select().from(orderItems);
    expect(items.map((i) => i.quantity)).toEqual([1]);
  });

  it("商品名被人改过（改完又解锁的也算）：来信不多加一行", async () => {
    await ship(T1, [CUP, 1]);
    await patchOrderFields(db, await first(), { itemName: "杯子" });
    await ship(T2, [CUP, 1]);
    await db.update(orders).set({ fieldLocks: {} });
    await ship(T2, [CUP, 1]);
    expect(await db.select().from(orderItems)).toHaveLength(1);
  });

  it("有确认信的，整单就那一样：发货信换了叫法，不多加一行", async () => {
    await confirm(NO, [CUP, 1]);
    await ship(T1, ["デモ 水筒 480ml", 1]);
    expect(await db.select().from(orderItems)).toHaveLength(1);
    expect(await fixes()).toEqual([]);
  });

  it("发货信先到、确认信后到，叫法不一样：整单就一样，不多加一行", async () => {
    await ship(T1, ["デモ 水筒 480ml", 1]);
    await confirm(NO, [CUP, 1]);
    expect(await db.select().from(orderItems)).toHaveLength(1);
    expect(await fixes()).toEqual([]);
  });

  it("退款信里列的另一样：不加", async () => {
    await ship(T1, [CUP, 1]);
    await mail("Your refund for ‘DEMO’", NO, [[BOX, 1]], T2);
    expect(await board()).toEqual([`${NO} ${CUP}×1`]);
  });
});

describe("一样的名字是另一样的开头", () => {
  it("登记的件数和信里一样：「按邮件核对」不叫人改", async () => {
    // 对成哪一行看编号大小，编号是随机的：多来几单
    for (let k = 1; k <= 8; k++) await confirm(`250-950000${k}-1000001`, [CUP, 1], [BLUE, 4]);
    expect(await fixes()).toEqual([]);
  });

  it("后来的信两样一起列：两行的名字不会改成一样的", async () => {
    for (let k = 1; k <= 8; k++) {
      const no = `250-950000${k}-1000001`;
      await confirm(no, [BLUE, 4], [CUP, 1]);
      await mail("已发货：“DEMO”", no, [[CUP, 1], [BLUE, 4]], `JD95000001${k}0`);
    }
    const names = (await db.select().from(orderItems)).map((i) => `${i.name}×${i.quantity}`);
    expect([names.filter((x) => x === `${CUP}×1`).length, names.filter((x) => x === `${BLUE}×4`).length, names.length]).toEqual([8, 8, 16]);
  });
});
