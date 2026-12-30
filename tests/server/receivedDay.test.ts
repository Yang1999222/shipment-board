/**
 * 手动点「已签收」、没有轨迹的包裹：件挪走再挪回来，到手日期还是点的那天（server/services/stock/arrivals.ts）。
 * 点、撤销、挪、改单号全走页面用的接口，时钟拨到不同的日子。单号、商品、日期全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq, sql } from "drizzle-orm";
import type { ParcelsView } from "../../shared/domain/parcels.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItemAllocations, orderItems, orderPackages, orders, packages, salesChannels, stockUnits } from "../../server/db/schema.ts";
import { appendPackageEvent } from "../../server/services/orders.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { dropOtherArrival } from "../../server/services/lastTrack.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { call } from "./googleFake.ts";

/** 快递查到了什么；空着就是查不到。存完会在后台查一次物流，也走这里 */
const courier = vi.hoisted(() => ({ says: null as object | null }));
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: async () => courier.says ?? { ok: false, provider: "fake", events: [] } }));

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  vi.useFakeTimers({ toFake: ["Date"] });
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});

/** 把钟拨到 12 月这一天（北京时间上午 11 点），再过几分钟 */
const on = (day: number, minute = 0) => vi.setSystemTime(new Date(Date.UTC(2026, 11, day, 3, minute)));
beforeEach(async () => {
  on(1);
  await client.exec("truncate orders, packages, events, cost_entries, deleted_shipments, audit_logs, consolidations, sales cascade");
});

const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  // 地址写错了没有接口接，状态是 0
  if (r.status < 200 || r.status >= 300 || r.json?.ok === false) throw new Error(`${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
type Order = { id: string; items: string[]; boxes: string[] };
/** 一单两样（A、B 各几件），两个包裹都在路上：A 在包裹 1，B 在包裹 2 */
async function order(counts = [1, 1]): Promise<Order> {
  n += 1;
  const orderNo = `250-${9_800_000 + n}-1000001`;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "CNY", amount: "400", status: "运输中" }).returning();
  const items: string[] = [];
  const boxes: string[] = [];
  for (const [i, quantity] of counts.entries()) {
    items.push((await db.insert(orderItems).values({ orderId: o!.id, name: `DEMO ${"AB"[i]}`, quantity, unitPrice: "100" }).returning())[0]!.id);
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: `JDDAY${n}X${i + 1}`, stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    await db.insert(orderItemAllocations).values({ orderItemId: items[i]!, packageId: p!.id, quantity });
    boxes.push(p!.id);
  }
  await refreshOrderStatus(db, o!.id);
  await ensureStock(db);
  return { id: o!.id, items, boxes };
}
const sign = (box: string) => ok("POST", `/api/packages/${box}/complete`, {});
const undo = (box: string) => ok("POST", `/api/packages/${box}/complete/undo`, {});
/** 「包裹和商品」里改成这样再存：每个包裹里第几样几件；没列到的就是还没定 */
async function put(o: Order, ...boxes: [item: number, quantity: number][][]) {
  const v = (await ok("GET", `/api/orders/${o.id}/parcels`)).view as ParcelsView;
  await ok("PUT", `/api/orders/${o.id}/parcels`, { expectedVersion: v.rowVersion, parcels: o.boxes.map((id, i) => ({ id, items: (boxes[i] ?? []).map(([l, quantity]) => ({ itemId: o.items[l]!, quantity })) })) });
}
/** 看一次库存，每件：哪样、在第几个包裹（0 = 没选）、哪天到手 */
const units = async (o: Order) => {
  await ensureStock(db);
  const rows = await db.select({ u: stockUnits, name: orderItems.name }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.name), asc(stockUnits.seq));
  return rows.map(({ u, name }) => `${name.slice(-1)} 包裹${o.boxes.indexOf(u.packageId ?? "") + 1} ${u.receivedAt ? `${u.receivedAt.getUTCDate()}号` : "没到手"}`);
};

it("数据库的钟跟着拨", async () => {
  on(7);
  const { rows } = (await db.execute(sql`select now() as now`)) as unknown as { rows: { now: string }[] };
  expect(new Date(rows[0]!.now).toISOString().slice(0, 10)).toBe("2026-12-07");
});

describe("回到同一个包裹：恢复原来的到手日期", () => {
  it.each([["挪到还在路上的包裹", 1], ["拿出来、没说放哪", 0]] as const)("%s，过几天再挪回来", async (_, box) => {
    const o = await order();
    on(5);
    await sign(o.boxes[0]!);
    expect(await units(o)).toEqual(["A 包裹1 5号", "B 包裹2 没到手"]);
    on(10);
    await put(o, [], box ? [[0, 1], [1, 1]] : [[1, 1]]);
    expect(await units(o)).toEqual([`A 包裹${box ? 2 : 0} 没到手`, "B 包裹2 没到手"]);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect(await units(o)).toEqual(["A 包裹1 5号", "B 包裹2 没到手"]);
  });

  it("挪走、挪回来之间没人看过库存，也一样", async () => {
    const o = await order();
    on(5);
    await sign(o.boxes[0]!);
    on(10);
    await put(o, [], [[0, 1], [1, 1]]);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect(await units(o)).toEqual(["A 包裹1 5号", "B 包裹2 没到手"]);
  });

  it("库存页上点「已签收」的，也一样", async () => {
    const o = await order();
    on(5);
    await ok("POST", "/api/stock/receive", { packageIds: [o.boxes[0]] });
    on(10);
    await put(o, [], [[1, 1]]);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect((await units(o))[0]).toBe("A 包裹1 5号");
  });

  it("在运单详情里改成「已签收」的，也一样", async () => {
    const o = await order();
    on(5);
    await ok("POST", `/api/packages/${o.boxes[0]}/correct-stage`, { toStage: "delivered", reason: "编的原因" });
    expect((await units(o))[0]).toBe("A 包裹1 5号");
    on(10);
    await put(o, [], [[1, 1]]);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect((await units(o))[0]).toBe("A 包裹1 5号");
  });
});

describe("挪到另一个已签收的包裹：不带旧日期", () => {
  it.each([["直接挪过去", false], ["先拿出来、没说放哪", true]] as const)("%s：用那个包裹点的那天；挪回来又是原来的", async (_, aside) => {
    const o = await order();
    on(5);
    await sign(o.boxes[0]!);
    on(8);
    await sign(o.boxes[1]!);
    expect(await units(o)).toEqual(["A 包裹1 5号", "B 包裹2 8号"]);
    on(10);
    if (aside) await put(o, [], [[1, 1]]);
    await put(o, [], [[0, 1], [1, 1]]);
    expect(await units(o)).toEqual(["A 包裹2 8号", "B 包裹2 8号"]);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect(await units(o)).toEqual(["A 包裹1 5号", "B 包裹2 8号"]);
  });
});

describe("点「已签收」、撤销、再点：用新点的那次", () => {
  it.each([["中间看过库存", true], ["中间没人看过库存", false]] as const)("件一直在里面，%s", async (_, look) => {
    const o = await order();
    on(5);
    await sign(o.boxes[0]!);
    expect((await units(o))[0]).toBe("A 包裹1 5号");
    on(10);
    await undo(o.boxes[0]!);
    if (look) expect((await units(o))[0]).toBe("A 包裹1 没到手");
    on(10, 1);
    await sign(o.boxes[0]!);
    expect((await units(o))[0]).toBe("A 包裹1 10号");
  });

  it.each([["中间看过库存", true], ["中间没人看过库存", false]] as const)("在运单详情里改成运输中、又改回来，%s", async (_, look) => {
    const o = await order();
    const stage = (toStage: string) => ok("POST", `/api/packages/${o.boxes[0]}/correct-stage`, { toStage, reason: "编的原因" });
    on(5);
    await stage("delivered");
    expect((await units(o))[0]).toBe("A 包裹1 5号");
    on(10);
    await stage("in_transit");
    if (look) expect((await units(o))[0]).toBe("A 包裹1 没到手");
    on(10, 1);
    await stage("delivered");
    expect((await units(o))[0]).toBe("A 包裹1 10号");
  });

  it.each([["中间看过库存", true], ["中间没人看过库存", false]] as const)("撤销、再点的时候件在别的包裹里，%s", async (_, look) => {
    const o = await order();
    on(5);
    await sign(o.boxes[0]!);
    await units(o);
    on(8);
    await put(o, [], [[0, 1], [1, 1]]);
    if (look) await units(o);
    on(10);
    await undo(o.boxes[0]!);
    if (look) await units(o);
    on(10, 1);
    await sign(o.boxes[0]!);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect((await units(o))[0]).toBe("A 包裹1 10号");
  });

  it.each([["中间看过库存", true], ["中间没人看过库存", false]] as const)("没选包裹、跟着整单算到手的那件也一样，%s", async (_, look) => {
    const o = await order([2, 1]);
    await put(o, [[0, 1], [1, 1]]);
    on(3);
    await sign(o.boxes[0]!);
    expect(await units(o)).toEqual(["A 包裹1 3号", "A 包裹0 没到手", "B 包裹1 3号"]);
    on(5);
    await sign(o.boxes[1]!);
    expect(await units(o)).toEqual(["A 包裹1 3号", "A 包裹0 5号", "B 包裹1 3号"]);
    on(10);
    await undo(o.boxes[1]!);
    if (look) expect(await units(o)).toEqual(["A 包裹1 3号", "A 包裹0 没到手", "B 包裹1 3号"]);
    on(10, 1);
    await sign(o.boxes[1]!);
    expect(await units(o)).toEqual(["A 包裹1 3号", "A 包裹0 10号", "B 包裹1 3号"]);
  });
});

describe("点错了撤销，过两天快递自己查到了：用快递写的那天", () => {
  it.each([
    ["签收了，中间看过库存", "已签收，签收人：前台", "delivered", true],
    ["签收了，中间没人看过库存", "已签收，签收人：前台", "delivered", false],
    ["到了驿站，中间没人看过库存", "您的快件已到达菜鸟驿站，请凭取件码及时领取", "in_transit", false],
  ] as const)("%s", async (_, text, status, look) => {
    const o = await order();
    on(5);
    await sign(o.boxes[0]!);
    expect((await units(o))[0]).toBe("A 包裹1 5号");
    on(10);
    await undo(o.boxes[0]!);
    if (look) expect((await units(o))[0]).toBe("A 包裹1 没到手");
    on(12, 30);
    courier.says = { ok: true, provider: "fake", status, events: [{ time: new Date(Date.UTC(2026, 11, 12, 3)).toISOString(), description: text }] };
    try {
      expect((await refreshPackageTrack(db, o.boxes[0]!, { force: true })).ok).toBe(true);
    } finally {
      courier.says = null;
    }
    expect((await units(o))[0]).toBe("A 包裹1 12号");
  });
});

describe("单号改错时清掉的：照旧清，不找回来", () => {
  /** 错单号 5 号写过「已签收」；8 号改对；对的单号查到 7 号签收 */
  const wrong = async (away: (o: Order) => Promise<void> = async () => {}) => {
    const o = await order();
    const box = o.boxes[0]!;
    on(5);
    await appendPackageEvent(db, box, { occurredAt: new Date().toISOString(), summary: "已签收", eventType: "track_poll" });
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, box));
    expect((await units(o))[0]).toBe("A 包裹1 5号");
    on(6);
    await away(o);
    on(8);
    await ok("POST", `/api/packages/${box}/tracking`, { trackingNo: `JDDAYFIX${n}` });
    on(8, 5);
    await appendPackageEvent(db, box, { occurredAt: new Date(Date.UTC(2026, 11, 7, 3)).toISOString(), summary: "妥投", eventType: "track_poll" });
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, box));
    await dropOtherArrival(db, box);
    return o;
  };
  it("件一直在里面", async () => {
    const o = await wrong();
    expect((await units(o))[0]).toBe("A 包裹1 7号");
  });
  it("改对以前挪走的，改对以后再挪回来", async () => {
    const o = await wrong((x) => put(x, [], [[0, 1], [1, 1]]));
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect((await units(o))[0]).toBe("A 包裹1 7号");
  });
  it("改对以后挪走再挪回来", async () => {
    const o = await wrong();
    on(10);
    await put(o, [], [[1, 1]]);
    on(12);
    await put(o, [[0, 1]], [[1, 1]]);
    expect((await units(o))[0]).toBe("A 包裹1 7号");
  });
});

it("上架、卖出的不动：同一样里没动过的挪走再挪回来，它们的日期、位置都不变", async () => {
  const o = await order([3, 1]);
  on(5);
  await sign(o.boxes[0]!);
  await units(o);
  const mine = await db.select({ id: stockUnits.id }).from(stockUnits).where(eq(stockUnits.orderItemId, o.items[0]!)).orderBy(asc(stockUnits.seq));
  const [channel] = await db.select({ id: salesChannels.id }).from(salesChannels);
  on(6);
  await ok("POST", "/api/stock/list", { channelIds: [channel!.id], unitIds: [mine[0]!.id], price: "300" });
  await ok("POST", "/api/sales", { channelId: channel!.id, unitIds: [mine[1]!.id], price: "300" });
  on(10);
  await put(o, [[0, 2]], [[0, 1], [1, 1]]);
  expect(await units(o)).toEqual(["A 包裹1 5号", "A 包裹1 5号", "A 包裹2 没到手", "B 包裹2 没到手"]);
  on(12);
  await put(o, [[0, 3]], [[1, 1]]);
  expect(await units(o)).toEqual(["A 包裹1 5号", "A 包裹1 5号", "A 包裹1 5号", "B 包裹2 没到手"]);
});
