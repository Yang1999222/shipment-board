/**
 * v3.13.1 两张重复的单各记过同一笔费用：合并后只算一笔，拆开后各归各的，和合并前一样。
 * 说不准是不是同一笔的，两笔都算着，说一声。数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, deletedShipments, events, orderItems, orderPackages, orders, packageLegs, packages, stockUnits } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const NO = "250-9360001-1000001";
/** 同一个号的几种写法：旧版本就是这样留下重复的 */
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, `\u202b${NO}`] as const;
const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
const [T1, T2] = ["JD9360000001", "JD9360000002"] as const;
const AT = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);
const DAY = "2026-12-03";

let db: AppDb;
let client: PGlite;
let clear = "";
let nth = 0;
const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const empty: string[] = [];
  for (const { t } of await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public'")) if (!/migrations$/.test(t) && !(await rowsOf(`select 1 from "${t}" limit 1`)).length) empty.push(`"${t}"`);
  clear = `truncate ${empty.join(", ")} cascade`;
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec(clear);
  nth = 0;
});

// —— 造数据、点按钮 ——
type Fee = { amount?: string; kind?: string; currency?: string; paidAt?: Date };
type Box = { no: string | null; fees?: Fee[]; stage?: string; legs?: number; carrier?: string | null; events?: number };
const fee = (packageId: string, f: Fee = {}) => db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: packageId, amount: "30", currency: "CNY", paidAt: AT(50), note: "新增订单时填的运费", ...f });
/** 一张单，付了 100 CNY 买一件；每个包裹默认带一笔 30 的转运费 */
async function order(boxes: Box[], o: { name?: string; amount?: string; quantity?: number } = {}) {
  const orderNo = NOS[nth]!;
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "CNY", amount: o.amount ?? "100", createdAt: AT(nth++) }).returning();
  await db.insert(orderItems).values({ orderId: row!.id, name: o.name ?? CUP, quantity: o.quantity ?? 1 });
  const pkgs: string[] = [];
  for (const b of boxes) {
    const stage = b.stage ?? "in_transit";
    const [p] = await db.insert(packages).values({ carrier: b.carrier === undefined ? "京东" : b.carrier, trackingNo: b.no, stage, createdAt: AT(nth) }).returning();
    pkgs.push(p!.id);
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: p!.id });
    const legs = b.legs ?? 1;
    for (let s = 1; s <= legs; s++) await db.insert(packageLegs).values({ packageId: p!.id, seq: s, carrier: p!.carrier, trackingNo: s === legs ? b.no : `DEMOLEG${nth}${s}`, stage: s === legs ? stage : "at_warehouse" });
    for (let e = 0; e < (b.events ?? 0); e++) await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: AT(20 + e), summary: `轨迹${nth}${e}` });
    for (const f of b.fees ?? [{}]) await fee(p!.id, f);
  }
  await refreshOrderStatus(db, row!.id);
  return { id: row!.id, pkgs };
}
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const merge = async (keepId: string, dropIds: string[], more: object = {}): Promise<string[]> => ((await ok("POST", "/api/orders/merge", { keepId, dropIds, ...more })).notes as string[]).filter((x) => /一样的|同一笔/.test(x));
const trashOf = async (orderId: string) => (await db.select().from(deletedShipments).where(eq(deletedShipments.orderId, orderId))).map((r) => r.id);
const back = async (...orderIds: string[]) => {
  const ids = (await Promise.all(orderIds.map(trashOf))).flat();
  const r = (await ok("POST", "/api/trash/restore", { ids })) as { failed: unknown[]; notes: { note: string }[] };
  if (r.failed.length) throw new Error(`恢复失败 ${JSON.stringify(r.failed)}`);
  return r.notes.map((x) => x.note);
};
const purge = async (orderId: string) => ok("POST", "/api/trash/purge", { ids: await trashOf(orderId) });
/** 每张单的件一共摊到多少费用 */
async function feesOf(...orderIds: string[]): Promise<number[]> {
  await ensureStock(db);
  expect(await reconcileStock(db), "对完账再对还有变化").toBe(false);
  const rows = await db.select({ orderId: orderItems.orderId, fees: stockUnits.feesCny }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId));
  return orderIds.map((id) => Number(rows.filter((r) => r.orderId === id).reduce((n, r) => n + Number(r.fees ?? 0), 0).toFixed(2)));
}
type Unit = { id: string; cost: { total: string } };
const unitsOf = async (orderId: string) => (await ok("GET", `/api/stock?status=all&order=${orderId}`)).units as Unit[];
const total = async (orderId: string) => (await unitsOf(orderId)).reduce((n, u) => n + Number(u.cost.total), 0);
/** 买几件、退了几件的钱；只退钱的货还在。返回这笔退款分成的几条 */
async function refunded(o: { quantity?: number; of?: number; day?: string; amount?: string; back?: boolean } = {}) {
  const made = await order([{ no: T1, fees: [] }], { quantity: o.quantity ?? 2 });
  const ids = (await unitsOf(made.id)).slice(0, o.of ?? 1).map((u) => u.id);
  const r = await ok("POST", `/api/stock/refunds/${made.id}`, { amount: o.amount ?? "20", currency: "CNY", paidDay: o.day ?? DAY, unitIds: ids, back: o.back ?? false });
  return { ...made, units: ids, refund: r.ids as string[] };
}
/** 每笔费用记在哪个包裹上：整行都比 */
const booked = async () => (await rowsOf<{ j: object }>("select to_jsonb(c) as j from cost_entries c")).map((r) => JSON.stringify(r.j)).sort();
const yearTotal = async () => Number((await db.select().from(costEntries)).reduce((n, c) => n + Number(c.amount), 0));

const ONCE = expect.stringMatching(new RegExp(`同一笔.*转运费 30 CNY.*${DAY}.*只算一`));
const DOUBT = expect.stringMatching(new RegExp(`2 笔一样的转运费 30 CNY.*${DAY}`));

describe("说的是同一个包裹：只算一笔", () => {
  it("两边都写了同一个单号：合并后只算一笔，写明；拆开后各有各的，和合并前一样", async () => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T1 }]);
    const was = await booked();
    expect(await feesOf(a.id, b.id)).toEqual([30, 30]);
    expect(await merge(a.id, [b.id])).toEqual([ONCE]);
    expect(await feesOf(a.id)).toEqual([30]);
    expect(await yearTotal(), "账单页的转运费也只算一笔").toBe(30);
    await back(b.id);
    expect(await booked()).toEqual(was);
    expect(await feesOf(a.id, b.id)).toEqual([30, 30]);
  });

  it("留下的是合掉那张的包裹（它的运输段多）：也一样", async () => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T1, legs: 3 }]);
    const was = await booked();
    expect(await merge(a.id, [b.id])).toEqual([ONCE]);
    expect(await feesOf(a.id)).toEqual([30]);
    await back(b.id);
    expect(await booked()).toEqual(was);
    expect(await feesOf(a.id, b.id)).toEqual([30, 30]);
  });

  it("一边还没单号、一边有：也是同一个包裹", async () => {
    for (const [x, y] of [[null, T1], [T1, null]] as const) {
      await client.exec(clear);
      nth = 0;
      const a = await order([{ no: x }]);
      const b = await order([{ no: y }]);
      const was = await booked();
      expect(await merge(a.id, [b.id])).toEqual([ONCE]);
      expect(await feesOf(a.id)).toEqual([30]);
      await back(b.id);
      expect(await booked()).toEqual(was);
    }
  });

  it("都没单号（新增订单时填了运费，录了两遍）：是同一个包裹，合成一个", async () => {
    const a = await order([{ no: null, stage: "pending_ship", carrier: null }]);
    const b = await order([{ no: null, stage: "pending_ship" }]);
    const was = await booked();
    expect(await merge(a.id, [b.id])).toEqual([ONCE]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).toHaveLength(1);
    expect(await feesOf(a.id)).toEqual([30]);
    await back(b.id);
    expect(await booked()).toEqual(was);
    expect((await db.select().from(orderPackages)).map((l) => [l.orderId, l.packageId]).sort()).toEqual([[a.id, a.pkgs[0]], [b.id, b.pkgs[0]]].sort());
    expect(await feesOf(a.id, b.id)).toEqual([30, 30]);
  });

  it("都没单号、没有一样的费用：两个包裹照旧都留着", async () => {
    const a = await order([{ no: null, fees: [] }]);
    const b = await order([{ no: null, fees: [{}] }]);
    expect(await merge(a.id, [b.id])).toEqual([]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).toHaveLength(2);
    expect(await feesOf(a.id)).toEqual([30]);
  });

  it("一张单自己就记了两笔一样的：两笔都算，不会被另一张的冲掉", async () => {
    const a = await order([{ no: T1, fees: [{}, {}] }]);
    const b = await order([{ no: T1 }]);
    const was = await booked();
    expect(await merge(a.id, [b.id])).toEqual([ONCE]);
    expect(await feesOf(a.id)).toEqual([60]);
    await back(b.id);
    expect(await booked()).toEqual(was);
    await merge(b.id, [a.id]);
    expect(await feesOf(b.id), "反过来合也是两笔").toEqual([60]);
  });

  it("本来就在一个包裹上的两笔，另一张没记过：都算，不用说", async () => {
    const a = await order([{ no: T1, fees: [] }]);
    const b = await order([{ no: T1, fees: [{}, {}] }]);
    expect(await merge(a.id, [b.id])).toEqual([]);
    expect(await feesOf(a.id)).toEqual([60]);
  });

  it.each([["种类", { kind: "import_tax" }], ["金额", { amount: "31" }], ["币种", { currency: "JPY" }], ["日期", { paidAt: AT(80) }]])("%s不一样的都算，不提醒", async (_, more) => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T1, fees: [more] }]);
    expect(await merge(a.id, [b.id])).toEqual([]);
    expect(await db.select().from(costEntries)).toHaveLength(2);
  });

  it("合着的时候把那笔删了：拆开后留下的单没有，另一张的还在", async () => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T1 }]);
    await merge(a.id, [b.id]);
    const [c] = await db.select().from(costEntries);
    await ok("DELETE", `/api/costs/${c!.id}`);
    expect(await feesOf(a.id)).toEqual([0]);
    await back(b.id);
    expect(await feesOf(a.id, b.id)).toEqual([0, 30]);
  });

  it("合掉的那张永久删除：留下的单还是一笔", async () => {
    for (const legs of [1, 3]) {
      await client.exec(clear);
      nth = 0;
      const a = await order([{ no: T1 }]);
      const b = await order([{ no: T1, legs }]);
      await merge(a.id, [b.id]);
      await purge(b.id);
      expect(await feesOf(a.id)).toEqual([30]);
      expect(await db.select().from(costEntries)).toHaveLength(1);
    }
  });
});

describe("三张各记过同一笔", () => {
  /** 谁的运输段多，留下的就是谁的包裹；甲没记过费用时，算数的那笔是乙或丙的 */
  const CASES = [["甲", 0, true], ["乙", 1, true], ["丙", 2, true], ["甲", 0, false], ["乙", 1, false], ["丙", 2, false]] as const;
  const three = async (most: number, first: boolean) => {
    const [a, b, c] = [await order([{ no: T1, legs: most === 0 ? 3 : 1, fees: first ? [{}] : [] }]), await order([{ no: T1, legs: most === 1 ? 3 : 1 }]), await order([{ no: T1, legs: most === 2 ? 3 : 1 }])];
    return { a: a!, b: b!, c: c!, own: first ? 30 : 0 };
  };

  it.each(CASES)("留下的是%s的包裹（%i，甲自己记过 %s）：先拆出一张，留下的还合着另一张，两边各算一笔；都拆开，和合并前一样", async (_n, most, first) => {
    for (const flip of [false, true]) {
      await client.exec(clear);
      nth = 0;
      const { a, b, c, own } = await three(most, first);
      const was = await booked();
      expect(await merge(a.id, [b.id, c.id])).toEqual([ONCE]);
      expect(await feesOf(a.id)).toEqual([30]);
      const [x, y] = flip ? [c, b] : [b, c];
      await back(x.id);
      const [left, out] = await feesOf(a.id, x.id);
      expect(left! + out!, "拆出来的和还合着的各有一笔").toBe(60);
      await back(y.id);
      expect(await booked()).toEqual(was);
      expect(await feesOf(a.id, b.id, c.id)).toEqual([own, 30, 30]);
    }
  });

  it.each(CASES)("留下的是%s的包裹（%i，甲自己记过 %s）：永久删除一张，再拆出另一张，留下的单还有它自己的一笔", async (_n, most, first) => {
    for (const flip of [false, true]) {
      await client.exec(clear);
      nth = 0;
      const { a, b, c } = await three(most, first);
      await merge(a.id, [b.id, c.id]);
      const [gone, y] = flip ? [c, b] : [b, c];
      await purge(gone.id);
      expect(await feesOf(a.id)).toEqual([30]);
      await back(y.id);
      const [left, out] = await feesOf(a.id, y.id);
      expect(left! + out!).toBe(60);
      expect(await db.select().from(costEntries)).toHaveLength(2);
    }
  });

  it("乙的包裹和没合进来的丙是同一个：并到丙的包裹上，只算一笔；丙后来合进来又拆出去，还是一笔", async () => {
    const [a, b, c] = [await order([{ no: T2, fees: [] }]), await order([{ no: T1 }]), await order([{ no: T1 }])];
    const was = await booked();
    await merge(a!.id, [b!.id], { separateIds: [c!.id] });
    expect(await feesOf(a!.id, c!.id)).toEqual([0, 30]);
    const between = await booked();
    await merge(a!.id, [c!.id]);
    expect(await feesOf(a!.id)).toEqual([30]);
    await back(c!.id);
    expect(await booked()).toEqual(between);
    expect(await feesOf(a!.id, c!.id)).toEqual([0, 30]);
    await back(b!.id);
    expect(await booked()).toEqual(was);
  });

  it("乙、丙的包裹都并到没合进来的丁的包裹上：先拆出乙，丁的包裹上还有丙的那笔", async () => {
    const [a, b, c, d] = [await order([{ no: T2, fees: [] }]), await order([{ no: T1 }]), await order([{ no: T1 }]), await order([{ no: T1, fees: [] }])];
    const was = await booked();
    await merge(a!.id, [b!.id, c!.id], { separateIds: [d!.id] });
    expect(await feesOf(a!.id, d!.id)).toEqual([0, 30]);
    await back(b!.id);
    expect(await feesOf(a!.id, b!.id, d!.id)).toEqual([0, 30, 30]);
    await back(c!.id);
    expect(await booked()).toEqual(was);
  });

  it("都没单号的三张：也合成一个包裹、一笔费用；一张张拆开都对", async () => {
    const [a, b, c] = [await order([{ no: null }]), await order([{ no: null }]), await order([{ no: null }])];
    const was = await booked();
    expect(await merge(a!.id, [b!.id, c!.id])).toEqual([ONCE]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a!.id))).toHaveLength(1);
    expect(await feesOf(a!.id)).toEqual([30]);
    await back(c!.id);
    expect(await feesOf(a!.id, c!.id)).toEqual([30, 30]);
    await back(b!.id);
    expect(await booked()).toEqual(was);
  });
});

describe("合着的时候单独恢复一个包裹", () => {
  const drop = (orderId: string, packageId: string) => ok("POST", "/api/shipments/delete", { items: [{ orderId, packageId }] });
  const backBox = async (packageId: string): Promise<string[]> => {
    const [t] = await db.select().from(deletedShipments).where(eq(deletedShipments.packageId, packageId));
    const r = (await ok("POST", "/api/trash/restore", { ids: [t!.id] })) as { failed: unknown[]; notes: { note: string }[] };
    if (r.failed.length) throw new Error(`恢复失败 ${JSON.stringify(r.failed)}`);
    return r.notes.map((x) => x.note).filter((x) => /同一笔/.test(x));
  };

  it("合掉的那张更早删掉的：单子上已经有同单号的，并成一个，还是一笔；拆开后各归各的", async () => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T1 }, { no: T2, fees: [] }]);
    const was = await booked();
    await drop(b.id, b.pkgs[0]!);
    expect(await merge(a.id, [b.id])).toEqual([]);
    expect(await backBox(b.pkgs[0]!)).toEqual([ONCE]);
    expect(await feesOf(a.id)).toEqual([30]);
    await back(b.id);
    expect(await booked()).toEqual(was);
    expect(await feesOf(a.id, b.id)).toEqual([30, 30]);
  });

  it("保留的那张自己更早删掉的：也一样", async () => {
    const a = await order([{ no: T1 }, { no: T2, fees: [] }]);
    const b = await order([{ no: T1 }]);
    const was = await booked();
    await drop(a.id, a.pkgs[0]!);
    expect(await merge(a.id, [b.id])).toEqual([]);
    expect(await backBox(a.pkgs[0]!)).toEqual([ONCE]);
    expect(await feesOf(a.id)).toEqual([30]);
    await back(b.id);
    expect(await booked()).toEqual(was);
    expect(await feesOf(a.id, b.id)).toEqual([30, 30]);
  });

  it("还合着另一张，它也记过这一笔：并进来的不多算；算数的那笔跟着拆走了，还有一笔", async () => {
    const [a, b, c] = [await order([{ no: T2, fees: [] }]), await order([{ no: T1, legs: 3 }]), await order([{ no: T1 }, { no: null, fees: [], events: 1 }])];
    const was = await booked();
    await drop(c!.id, c!.pkgs[0]!);
    await merge(a!.id, [b!.id, c!.id]);
    expect(await backBox(c!.pkgs[0]!)).toEqual([ONCE]);
    expect(await feesOf(a!.id)).toEqual([30]);
    await back(b!.id);
    const [left, out] = await feesOf(a!.id, b!.id);
    expect(left! + out!, "拆出来的和还合着的各有一笔").toBe(60);
    await back(c!.id);
    expect(await booked()).toEqual(was);
  });
});

describe("说不准是不是同一笔：都算着，说一声", () => {
  it("记在两个不同单号的包裹上：都算，提醒写明在哪两个包裹上", async () => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T2 }]);
    const said = await merge(a.id, [b.id]);
    expect(said).toEqual([DOUBT]);
    expect(said[0]).toContain(T1);
    expect(said[0]).toContain(T2);
    expect(await feesOf(a.id)).toEqual([60]);
  });

  it("两张单都有这两个包裹、各记过两笔：是同两个包裹，各算一笔，不提醒", async () => {
    const a = await order([{ no: T1 }, { no: T2 }]);
    const b = await order([{ no: T1 }, { no: T2, legs: 3 }]);
    expect(await merge(a.id, [b.id])).toEqual([ONCE]);
    expect(await feesOf(a.id)).toEqual([60]);
  });

  it("没单号的那个已经有轨迹、签收了，或者快递不一样：两个都留着，都算，提醒", async () => {
    const CASES: [Box, Box][] = [[{ no: null, events: 1 }, { no: null, events: 1 }], [{ no: null, stage: "delivered" }, { no: null }], [{ no: null, carrier: "顺丰" }, { no: null, carrier: "京东" }], [{ no: null, carrier: "顺丰" }, { no: T1, carrier: "京东" }]];
    for (const [x, y] of CASES) {
      await client.exec(clear);
      nth = 0;
      const a = await order([x]);
      const b = await order([y]);
      expect(await merge(a.id, [b.id]), JSON.stringify([x, y])).toEqual([DOUBT]);
      expect(await feesOf(a.id)).toEqual([60]);
    }
  });

  it("商品和金额都不一样、像是分开买的两样：没单号的包裹不当成一个，都算，提醒", async () => {
    const a = await order([{ no: null }]);
    const b = await order([{ no: null }], { name: LAMP, amount: "250" });
    expect(await merge(a.id, [b.id])).toEqual([DOUBT]);
    expect(await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).toHaveLength(2);
  });

  it("已取消的包裹上的那笔，搬到留下的包裹上：都算，提醒；拆开照旧", async () => {
    const a = await order([{ no: T1 }]);
    const b = await order([{ no: T2, stage: "cancelled" }]);
    const was = await booked();
    expect(await merge(a.id, [b.id])).toEqual([DOUBT]);
    expect(await feesOf(a.id)).toEqual([60]);
    await back(b.id);
    expect(await booked()).toEqual(was);
  });

  describe("记在件上的", () => {
    it("两张单各记过一笔一样的退款：两件都留着，都算，提醒到「库存和成本」里删", async () => {
      const [a, b] = [await refunded(), await refunded()];
      const said = await merge(a.id, [b.id]);
      expect(said).toEqual([expect.stringMatching(new RegExp(`2 笔一样的退款 20 CNY.*${DAY}.*库存和成本`))]);
      expect(await total(a.id)).toBe(60);
    });

    it("金额、日期不一样的，只有一张单记过的：不提醒", async () => {
      for (const [day, amount] of [["2026-12-04", "20"], [DAY, "21"]] as const) {
        await client.exec(clear);
        nth = 0;
        const [a, b] = [await refunded(), await refunded({ day, amount })];
        expect(await merge(a.id, [b.id])).toEqual([]);
      }
      await client.exec(clear);
      nth = 0;
      const a = await refunded();
      const b = await order([{ no: T1, fees: [] }], { quantity: 2 });
      expect(await merge(a.id, [b.id])).toEqual([]);
    });
  });
});

describe("几张单的件上都记过退款、放不下：说清先删哪张单的退款", () => {
  const refused = async (keepId: string, dropIds: string[], more: object = {}): Promise<string> => {
    const before = await booked();
    const r = await call(db, "POST", "/api/orders/merge", { keepId, dropIds, ...more });
    expect([r.status, r.json?.ok]).toEqual([409, false]);
    expect(await booked(), "没合并就什么都不动").toEqual(before);
    return r.json.message as string;
  };
  const drop = async (ids: readonly string[]) => {
    for (const id of ids) await ok("DELETE", `/api/costs/${id}`);
  };

  it("各买一件、各退过 20：先删要合掉的那张上的；删了就合得成，另一笔还在", async () => {
    for (const from of ["keep", "drop"]) {
      await client.exec(clear);
      nth = 0;
      const [a, b] = [await refunded({ quantity: 1 }), await refunded({ quantity: 1 })];
      const more = { itemsFrom: from === "keep" ? a.id : b.id };
      const said = await refused(a.id, [b.id], more);
      expect(said, from).toMatch(new RegExp(`要合掉的那张单上的退款 20 CNY（${DAY}）.*库存和成本`));
      expect(said).not.toContain("要保留的那张");
      await drop(b.refund);
      await merge(a.id, [b.id], more);
      expect(await total(a.id)).toBe(80);
    }
  });

  it("一笔退款分在几件上：合起来写成一笔", async () => {
    const [a, b] = [await refunded({ of: 2 }), await refunded({ of: 2, amount: "30.01" })];
    expect(b.refund).toHaveLength(2);
    expect(await refused(a.id, [b.id])).toContain(`退款 30.01 CNY（${DAY}）`);
    await drop(b.refund);
    await merge(a.id, [b.id]);
    expect(await total(a.id)).toBe(80);
  });

  it("要合掉的那张已经卖了，保留的那张只是退过钱：删保留的那张上的", async () => {
    const [a, b] = [await refunded({ quantity: 1 }), await order([{ no: T1, fees: [] }])];
    const { channel } = await ok("POST", "/api/sales-channels", { name: "DEMO 渠道" });
    await ok("POST", "/api/sales", { unitIds: (await unitsOf(b.id)).map((u) => u.id), channelId: channel.id, price: "300" });
    expect(await refused(a.id, [b.id])).toContain(`要保留的那张单上的退款 20 CNY（${DAY}）`);
    await drop(a.refund);
    await merge(a.id, [b.id]);
    expect(await total(a.id)).toBe(100);
  });

  it("三张都记过：要合掉的几张都要删；只有一张占着位置的，写明是哪天录入的那张", async () => {
    const [a, b, c] = [await refunded({ quantity: 1 }), await refunded({ quantity: 1 }), await refunded({ quantity: 1, amount: "15" })];
    const said = await refused(a!.id, [b!.id, c!.id]);
    expect(said).toMatch(/要合掉的那几张单上的退款 20 CNY（2026-12-03）、15 CNY（2026-12-03）/);
    await drop(b!.refund);
    expect(await refused(a!.id, [b!.id, c!.id])).toMatch(/要合掉的、2026-12-01 录入的那张单上的退款 15 CNY/);
    await drop(c!.refund);
    await merge(a!.id, [b!.id, c!.id]);
    expect(await total(a!.id)).toBe(80);
  });

  it("删了退款也放不下的，不出这个主意：货退回去出了库的、另外还记过费用的", async () => {
    for (const how of ["back", "cost"]) {
      await client.exec(clear);
      nth = 0;
      const [a, b] = [await refunded({ quantity: 1, back: how === "back" }), await refunded({ quantity: 1, back: how === "back" })];
      if (how === "cost") for (const o of [a, b]) await ok("POST", `/api/stock/units/${o.units[0]}/costs`, { kind: "other", amount: "3", currency: "CNY", paidAt: DAY });
      const said = await refused(a.id, [b.id]);
      expect(said, how).toContain("搬不过去");
      expect(said, how).not.toContain("退款");
    }
  });
});
