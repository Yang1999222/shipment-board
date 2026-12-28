/* eslint-disable @typescript-eslint/no-explicit-any */
/** 新增订单时一次填几个包裹（v3.11.0）：POST /api/orders 的 parcels。商品和单号全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packageLegs, packages, reviewItems, stockUnits } from "../../server/db/schema.ts";
import { createOrder } from "../../server/services/orders.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { pollActivePackages } from "../../server/services/trackRefresh.ts";
import { call } from "./googleFake.ts";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: query }));

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ ok: true, status: "in_transit", provider: "fake", events: [] });
});
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

const no = () => `DEMO-ADD-${++n}`;
const post = (body: Record<string, unknown>) => call(db, "POST", "/api/orders", { platform: "Amazon.co.jp", ...body });
const saved = async (body: Record<string, unknown>) => {
  const r = await post(body);
  expect(r.status, r.text.slice(0, 300)).toBe(201);
  return r.json.order as Record<string, any>;
};
/** 每行商品在第几个包裹里有几件：「名字 件数 价格 | 第几个×几件」 */
async function shape(order: Record<string, any>) {
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  const allocs = items.length ? await db.select().from(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, items.map((i) => i.id))) : [];
  const at = (id: string) => order.packages.findIndex((p: any) => p.id === id) + 1;
  return items
    .map((i) => `${i.name} ×${i.quantity} ${i.unitPrice == null ? "-" : Number(i.unitPrice)} | ${allocs.filter((a) => a.orderItemId === i.id).map((a) => `${at(a.packageId)}:${a.quantity}`).sort().join(" ")}`)
    .sort();
}
const boxes = (order: Record<string, any>) => order.packages.map((p: any) => [p.trackingNo, p.carrier, p.stage]);
const counts = async () => [(await db.select().from(orders)).length, (await db.select().from(orderItems)).length, (await db.select().from(packages)).length, (await db.select().from(orderPackages)).length];

describe("存完马上查", () => {
  const asked = () => query.mock.calls.map((c) => JSON.stringify(c).match(/DEMOQ\d+/)?.[0]).sort();
  const demo = (trackingNo: string) => ({ trackingNo, items: [{ name: `DEMO ${trackingNo || "没单号"}` }] });
  it("有单号的各查一次，没单号的不查；查不到也不影响存", async () => {
    await saved({ orderNo: no(), parcels: [demo("DEMOQ1"), demo("DEMOQ2"), demo("")] });
    await vi.waitFor(() => expect(asked()).toEqual(["DEMOQ1", "DEMOQ2"]));
    query.mockRejectedValue(new Error("DEMO 连不上"));
    expect(boxes(await saved({ orderNo: no(), parcels: [demo("DEMOQ3"), demo("DEMOQ4")] })).map((b: string[]) => b[0])).toEqual(["DEMOQ3", "DEMOQ4"]);
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(4));
  });
  it("只有一个包裹的（新写法、老写法）、没存成的，和以前一样不查", async () => {
    const orderNo = no();
    await saved({ orderNo, parcels: [demo("DEMOQ5")] });
    await saved({ orderNo: no(), items: [{ name: "DEMO A" }], package: { trackingNo: "DEMOQ6" } });
    expect((await post({ orderNo, parcels: [demo("DEMOQ7"), demo("DEMOQ8")] })).status).toBe(409);
    await new Promise((r) => setTimeout(r, 60));
    expect(query).not.toHaveBeenCalled();
  });
});

describe("存", () => {
  it("两个包裹各有单号、承运商、商品和价格；按填的先后列；各开一段运输", async () => {
    const o = await saved({
      orderNo: no(),
      currency: "JPY",
      amount: "5200",
      parcels: [
        { trackingNo: " sf demo 0001 ", items: [{ name: "DEMO 录音笔", quantity: 1, unitPrice: "3,300" }] },
        { trackingNo: "DEMO0002", carrier: "ups", items: [{ name: "DEMO 麦克风", quantity: 2, unitPrice: "950" }] },
      ],
    });
    // 承运商没填的按单号认，填了的用统一写法
    expect(boxes(o)).toEqual([["SFDEMO0001", "顺丰速运", "pending_ship"], ["DEMO0002", "UPS", "pending_ship"]]);
    expect(await shape(o)).toEqual(["DEMO 录音笔 ×1 3300 | 1:1", "DEMO 麦克风 ×2 950 | 2:2"].sort());
    expect([o.status, Number(o.amount), o.currency]).toEqual(["待发货", 5200, "JPY"]);
    const legs = await db.select().from(packageLegs).where(inArray(packageLegs.packageId, o.packages.map((p: any) => p.id)));
    expect(legs.map((l) => [l.seq, l.trackingNo]).sort()).toEqual([[1, "DEMO0002"], [1, "SFDEMO0001"]]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.objectId, o.id))).toHaveLength(1);
  });

  it("二十个包裹也按填的先后排，不是乱的", async () => {
    const o = await saved({ orderNo: no(), parcels: Array.from({ length: 20 }, (_, i) => ({ trackingNo: `DEMOSEQ${String(i).padStart(2, "0")}`, items: [{ name: `DEMO 第 ${i} 样` }] })) });
    expect(o.packages.map((p: any) => p.trackingNo)).toEqual(Array.from({ length: 20 }, (_, i) => `DEMOSEQ${String(i).padStart(2, "0")}`));
    const list = await call(db, "GET", "/api/orders?view=board");
    expect(list.json.orders.find((x: any) => x.id === o.id).packages.map((p: any) => p.trackingNo)).toEqual(o.packages.map((p: any) => p.trackingNo));
  });

  it("还没单号的先建着，是待发货、单号是空的；整单写了运输中也一样", async () => {
    const o = await saved({ orderNo: no(), status: "运输中", parcels: [{ trackingNo: "DEMO0101", items: [{ name: "DEMO 甲" }] }, { trackingNo: "  ", items: [{ name: "DEMO 乙" }] }] });
    expect(boxes(o)).toEqual([["DEMO0101", null, "in_transit"], [null, null, "pending_ship"]]);
  });

  it("有单号的都会去查件，没单号的不查", async () => {
    const o = await saved({ orderNo: no(), parcels: [{ trackingNo: "DEMOPOLL1", items: [{ name: "DEMO 甲" }] }, { items: [{ name: "DEMO 乙" }] }, { trackingNo: "DEMOPOLL2", items: [{ name: "DEMO 丙" }] }] });
    await pollActivePackages(db, { mode: "test" });
    const asked = new Set((await db.select().from(auditLogs).where(eq(auditLogs.action, "package.track_refresh"))).map((a) => a.objectId));
    expect(o.packages.map((p: any) => asked.has(p.id))).toEqual([true, false, true]);
  });

  it("同一样分在两个包裹里：同价的是一行、两份分配；价格不同的各是一行。同一个包裹里写两遍的合成一行", async () => {
    const same = await saved({ orderNo: no(), parcels: [{ items: [{ name: "DEMO 杯子", quantity: 1, unitPrice: "20" }] }, { items: [{ name: "demo  杯子", quantity: 2, unitPrice: "20.00" }] }] });
    expect(await shape(same)).toEqual(["DEMO 杯子 ×3 20 | 1:1 2:2"]);
    const apart = await saved({ orderNo: no(), parcels: [{ items: [{ name: "DEMO 杯子", unitPrice: "20" }] }, { items: [{ name: "DEMO 杯子", unitPrice: "25" }] }] });
    expect(await shape(apart)).toEqual(["DEMO 杯子 ×1 20 | 1:1", "DEMO 杯子 ×1 25 | 2:1"]);
    const twice = await saved({ orderNo: no(), parcels: [{ items: [{ name: "DEMO 碗" }, { name: "DEMO 碗", quantity: 2, unitPrice: "8" }] }, { items: [{ name: "DEMO 勺" }] }] });
    expect(await shape(twice)).toEqual(["DEMO 勺 ×1 - | 2:1", "DEMO 碗 ×3 8 | 1:3"]);
  });

  it("库存算到各自的包裹上，成本按标价摊实付", async () => {
    const cases = [
      { orderNo: no(), currency: "CNY", amount: "90", parcels: [{ trackingNo: "DEMOSTK1", items: [{ name: "DEMO 大", quantity: 1, unitPrice: "60" }] }, { items: [{ name: "DEMO 小", quantity: 2, unitPrice: "20" }] }] },
      { orderNo: no(), currency: "CNY", amount: "30", parcels: [{ items: [{ name: "DEMO 同", quantity: 1 }] }, { items: [{ name: "DEMO 同", quantity: 2 }] }] },
      { orderNo: no(), currency: "CNY", parcels: [{ items: [{ name: "DEMO 异", unitPrice: "20" }] }, { items: [{ name: "DEMO 异", unitPrice: "25" }] }] },
      { orderNo: no(), currency: "CNY", parcels: [{ items: [{ name: "DEMO 半", unitPrice: "20" }] }, { items: [{ name: "DEMO 半" }] }] },
    ];
    const got = [];
    for (const c of cases) {
      const o = await saved(c);
      await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, o.packages[1].id));
      await ensureStock(db);
      const items = await db.select({ id: orderItems.id, name: orderItems.name }).from(orderItems).where(eq(orderItems.orderId, o.id));
      const units = await db.select().from(stockUnits).where(inArray(stockUnits.orderItemId, items.map((i) => i.id)));
      got.push(units.map((u) => [o.packages.findIndex((p: any) => p.id === u.packageId) + 1, u.place, u.costCny]).sort());
    }
    expect(got).toEqual([
      [[1, "transit", "54.00"], [2, "inhand", "18.00"], [2, "inhand", "18.00"]],
      [[1, "transit", "10.00"], [2, "inhand", "10.00"], [2, "inhand", "10.00"]],
      [[1, "transit", "20.00"], [2, "inhand", "25.00"]],
      // 没写价的那件借同名那行的标价
      [[1, "transit", "20.00"], [2, "inhand", "20.00"]],
    ]);
  });

  it("parcels 只有一个：和老写法存出来的一样，不写分配", async () => {
    const a = await saved({ orderNo: no(), currency: "JPY", amount: "100", parcels: [{ trackingNo: "DEMOONE1", carrier: "DHL", items: [{ name: "DEMO 一样", quantity: 2, unitPrice: "50" }] }] });
    const b = await saved({ orderNo: no(), currency: "JPY", amount: "100", items: [{ name: "DEMO 一样", quantity: 2, unitPrice: "50" }], package: { trackingNo: "DEMOONE2", carrier: "DHL" } });
    expect([await shape(a), boxes(a).map((x: any) => x.slice(1)), a.status]).toEqual([await shape(b), boxes(b).map((x: any) => x.slice(1)), b.status]);
    expect(await shape(a)).toEqual(["DEMO 一样 ×2 50 | "]);
    // 没单号也没承运商：和以前一样先不建包裹
    expect((await saved({ orderNo: no(), parcels: [{ items: [{ name: "DEMO 空" }] }] })).packages).toEqual([]);
  });

  it("一个包裹几样物品：各是一行，价格、件数都在，不记「分过包裹」", async () => {
    const o = await saved({ orderNo: no(), currency: "JPY", parcels: [{ trackingNo: "DEMOMANY1", items: [{ name: "DEMO 甲", quantity: 2, unitPrice: "150" }, { name: "DEMO 乙", unitPrice: "3300" }] }] });
    expect(boxes(o).map((b) => b[0])).toEqual(["DEMOMANY1"]);
    expect((await shape(o)).sort()).toEqual(["DEMO 甲 ×2 150 | ", "DEMO 乙 ×1 3300 | "].sort());
  });

  it("商品按填的先后列，一个包裹、几个包裹都是", async () => {
    const names = (from: number, count: number) => Array.from({ length: count }, (_, i) => `DEMO 第${from + i}样`);
    const listed = async (o: Record<string, any>) => (await call(db, "GET", `/api/orders/${o.id}/parcels`)).json.view.items.map((i: any) => i.name);
    const one = await saved({ orderNo: no(), parcels: [{ trackingNo: no(), items: names(1, 12).map((name) => ({ name })) }] });
    expect(await listed(one)).toEqual(names(1, 12));
    const two = await saved({ orderNo: no(), parcels: [names(1, 8), names(9, 8)].map((list) => ({ trackingNo: no(), items: list.map((name) => ({ name })) })) });
    expect(await listed(two)).toEqual(names(1, 16));
  });

  it("老写法不变：没有承运商的不替人猜，没带 parcels 的照旧", async () => {
    const o = await saved({ orderNo: no(), items: [{ name: "DEMO 老" }], package: { trackingNo: "SFDEMO7777" } });
    expect(boxes(o)).toEqual([["SFDEMO7777", null, "pending_ship"]]);
    expect(await shape(o)).toEqual(["DEMO 老 ×1 - | "]);
    expect((await saved({ orderNo: no(), parcels: null, items: [{ name: "DEMO 老" }] })).packages).toEqual([]);
  });

  it("已经取消的单：包裹、商品都是取消的", async () => {
    const o = await saved({ orderNo: no(), status: "已取消", parcels: [{ trackingNo: "DEMODEAD1", items: [{ name: "DEMO 甲" }] }, { items: [{ name: "DEMO 乙" }] }] });
    expect([o.status, o.items.map((i: any) => i.cancelled), o.packages.map((p: any) => p.stage)]).toEqual(["已取消", [true, true], ["cancelled", "cancelled"]]);
  });

  it("价格里写了币种、整单没选的，跟着记上", async () => {
    const o = await saved({ orderNo: no(), parcels: [{ items: [{ name: "DEMO 甲", unitPrice: "$12" }] }, { items: [{ name: "DEMO 乙", unitPrice: "8" }] }] });
    expect(o.currency).toBe("USD");
  });
});

describe("不对的退回来，什么都不写", () => {
  const good = { items: [{ name: "DEMO 甲" }] };
  const cases: [string, Record<string, unknown>, string][] = [
    ["单号重复", { parcels: [{ ...good, trackingNo: "demo 9" }, good, { ...good, trackingNo: "DEMO9" }] }, "第 1 个和第 3 个包裹的单号一样，同一个单号只算一个包裹"],
    ["件数是 0", { parcels: [good, { items: [{ name: "DEMO 乙", quantity: 0 }] }] }, "第 2 个包裹里「DEMO 乙」的件数不对，请填 1 到 9999 的整数"],
    ["件数是小数", { parcels: [good, { items: [{ name: "DEMO 乙", quantity: 1.5 }] }] }, "第 2 个包裹里「DEMO 乙」的件数不对"],
    ["件数是文字", { parcels: [good, { items: [{ name: "DEMO 乙", quantity: "2" }] }] }, "第 2 个包裹里「DEMO 乙」的件数不对"],
    ["价格看不懂", { parcels: [{ items: [{ name: "DEMO 甲", unitPrice: "一百" }] }, good] }, "第 1 个包裹里「DEMO 甲」的价格看不出是多少"],
    ["价格是 0", { parcels: [good, { items: [{ name: "DEMO 乙", unitPrice: "0" }] }] }, "第 2 个包裹里「DEMO 乙」的价格看不出是多少"],
    ["价格是负数", { parcels: [good, { items: [{ name: "DEMO 乙", unitPrice: "-5" }] }] }, "第 2 个包裹里「DEMO 乙」的价格看不出是多少"],
    ["币种对不上", { currency: "JPY", parcels: [good, { items: [{ name: "DEMO 乙", unitPrice: "$12" }] }] }, "第 2 个包裹里「DEMO 乙」的价格写的是 USD，这一单是 JPY"],
    ["没写名字", { parcels: [good, { trackingNo: "DEMO8", items: [{ name: " " }] }] }, "第 2 个包裹还没写物品名称"],
    ["没写商品", { parcels: [good, { trackingNo: "DEMO8" }] }, "第 2 个包裹还没写物品名称"],
    ["同一个包裹里同名不同价", { parcels: [good, { items: [{ name: "DEMO 乙", unitPrice: "5" }, { name: "DEMO 乙", unitPrice: "6" }] }] }, "第 2 个包裹里「DEMO 乙」写了两遍，价格不一样"],
    ["单号不是文字", { parcels: [good, { ...good, trackingNo: 123 }] }, "第 2 个包裹的单号要是文字"],
    ["单号太长", { parcels: [good, { ...good, trackingNo: "D".repeat(81) }] }, "第 2 个包裹的单号太长"],
    ["不是一个包裹", { parcels: [good, null] }, "第 2 个包裹看不懂"],
    ["一个包裹也没有", { parcels: [] }, "没有包裹信息"],
    ["不是列表", { parcels: "x" }, "没有包裹信息"],
    ["二十一个", { parcels: Array.from({ length: 21 }, () => good) }, "一单最多 20 个包裹"],
    ["两种写法一起用", { parcels: [good, good], items: [{ name: "DEMO 甲" }] }, "不要再填 items 和 package"],
  ];
  it.each(cases)("%s", async (_, body, why) => {
    const before = await counts();
    const r = await post({ orderNo: no(), ...body });
    expect(r.status, r.text).toBe(400);
    expect(r.json.message).toContain(why);
    expect(await counts()).toEqual(before);
  });

  it("写到一半出错：前面写的都退回去", async () => {
    const before = await counts();
    // 不经过核对直接建：两份合起来超过数据库整数的上限，包裹已经写了，写商品那一步失败
    const parcels = ["DEMOTX1", "DEMOTX2"].map((trackingNo) => ({ trackingNo, carrier: "", items: [{ name: "DEMO 太多", quantity: 2_000_000_000, unitPrice: null }] }));
    await expect(createOrder(db, { platform: "Amazon.co.jp", orderNo: no(), parcels })).rejects.toThrow();
    expect(await counts()).toEqual(before);
  });
});

describe("订单号已经在看板里：进核实队列，第 2 个包裹不能丢", () => {
  const two = (a: string, b: string) => [
    { trackingNo: a, items: [{ name: "DEMO 甲", unitPrice: "10" }] },
    { trackingNo: b, items: [{ name: "DEMO 乙", quantity: 2 }] },
    { items: [{ name: "DEMO 丙" }] },
  ];
  const clash = async (a: string, b: string) => {
    const orderNo = `250-77${String(++n).padStart(5, "0")}-1234567`;
    const first = await saved({ orderNo, items: [{ name: "DEMO 原来的" }] });
    const r = await post({ orderNo, parcels: two(a, b) });
    expect(r.status).toBe(409);
    expect(await db.select().from(orders).where(eq(orders.orderNo, orderNo))).toHaveLength(1);
    return { first, reviewId: r.json.reviewItemId as string };
  };
  const resolve = (id: string, body: object) => call(db, "POST", `/api/review-items/${id}/resolve`, body);

  it("是同一单：有单号的都挂上去", async () => {
    const { first, reviewId } = await clash("DEMORV11", "DEMORV12");
    const r = await resolve(reviewId, { action: "link_existing", targetOrderId: first.id });
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    expect(r.json.said).toContain("DEMORV11、DEMORV12 已记到");
    const now = (await call(db, "GET", `/api/orders/${first.id}`)).json.order;
    expect(now.packages.map((p: any) => p.trackingNo).sort()).toEqual(["DEMORV11", "DEMORV12"]);
  });

  it("另建一单：三个包裹都在，商品各归各的", async () => {
    const { reviewId } = await clash("DEMORV21", "DEMORV22");
    const r = await resolve(reviewId, { action: "split" });
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    const [item] = await db.select().from(reviewItems).where(eq(reviewItems.id, reviewId));
    const made = (await call(db, "GET", `/api/orders/${(item!.resolution as any).sideEffect.orderId}`)).json.order;
    expect(made.packages.map((p: any) => p.trackingNo)).toEqual(["DEMORV21", "DEMORV22", null]);
    expect(await shape(made)).toEqual(["DEMO 丙 ×1 - | 3:1", "DEMO 乙 ×2 - | 2:2", "DEMO 甲 ×1 10 | 1:1"].sort());
  });
});
