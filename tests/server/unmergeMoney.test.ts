/**
 * 合并过的单再拆开，钱要对：合着时件数改少过、共用的包裹只拆出一张、几个没单号的包裹对几个单号。
 * 拆开后每张单的实付、退款、运费、成本和合并前一样；只拆一部分时，几张加起来不比整单少。数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, deletedShipments, orderItemAllocations, orderItems, orderPackages, orders, packageLegs, packages, salesChannels, stockMoves, stockUnits } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const NO = "250-9360001-1000001";
/** 同一个号的几种写法：旧版本就是这样留下重复的 */
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, `\u202b${NO}`, `Order Number ${NO}`] as const;
const [CUP, LAMP] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"] as const;
const [T1, T2] = ["JD9360000001", "JD9360000002"] as const;
const AT = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);

let db: AppDb;
let client: PGlite;
let clear = "";
let nth = 0;
let channelId = "";
const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const empty: string[] = [];
  for (const { t } of await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public'")) if (!/migrations$/.test(t) && !(await rowsOf(`select 1 from "${t}" limit 1`)).length) empty.push(`"${t}"`);
  clear = `truncate ${empty.join(", ")} cascade; delete from sales_channels where name_key = 'demo 渠道'`;
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec(clear);
  channelId = (await db.insert(salesChannels).values({ name: "DEMO 渠道", nameKey: "demo 渠道" }).returning())[0]!.id;
  nth = 0;
});

// —— 造数据、点按钮 ——
type Item = [name: string, quantity: number];
/** id：包裹编号的先后和录入的先后不是一回事；put：里面分了哪几样 */
type Box = { no: string | null; fee?: string; legs?: number; id?: number; put?: Item[]; stage?: string };
async function order(o: { items?: Item[]; amount?: string; boxes?: Box[]; share?: string[] } = {}) {
  const i = nth++;
  const orderNo = NOS[i]!;
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "CNY", amount: o.amount ?? "200", createdAt: AT(i) }).returning();
  const items = await db.insert(orderItems).values((o.items ?? [[CUP, 2]]).map(([name, quantity]) => ({ orderId: row!.id, name, quantity }))).returning();
  const boxes: string[] = [];
  for (const [k, b] of (o.boxes ?? []).entries()) {
    const stage = b.stage ?? "in_transit";
    const id = b.id ? { id: `00000000-0000-4000-a000-${String(b.id).padStart(12, "0")}` } : {};
    const [p] = await db.insert(packages).values({ ...id, carrier: "京东", trackingNo: b.no, stage, createdAt: AT(i + k) }).returning();
    boxes.push(p!.id);
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: p!.id });
    const legs = b.legs ?? 1;
    for (let s = 1; s <= legs; s++) await db.insert(packageLegs).values({ packageId: p!.id, seq: s, carrier: "京东", trackingNo: s === legs ? b.no : `DEMOLEG${i}${k}${s}`, stage: s === legs ? stage : "at_warehouse" });
    if (b.fee) await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: p!.id, amount: b.fee, currency: "CNY", paidAt: AT(50), createdAt: AT(50) });
    for (const [name, quantity] of b.put ?? []) await db.insert(orderItemAllocations).values({ orderItemId: items.find((x) => x.name === name)!.id, packageId: p!.id, quantity });
  }
  for (const id of o.share ?? []) await db.insert(orderPackages).values({ orderId: row!.id, packageId: id });
  await refreshOrderStatus(db, row!.id);
  await ensureStock(db);
  return { id: row!.id, boxes };
}
type Made = Awaited<ReturnType<typeof order>>;
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.status < 200 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const merge = async (keep: Made, drops: Made[], from = keep) => (await ok("POST", "/api/orders/merge", { keepId: keep.id, dropIds: drops.map((d) => d.id), itemsFrom: from.id })).notes as string[];
const back = async (...list: Made[]) => {
  const ids = (await db.select({ id: deletedShipments.id }).from(deletedShipments).where(inArray(deletedShipments.orderId, list.map((o) => o.id)))).map((r) => r.id);
  const r = (await ok("POST", "/api/trash/restore", { ids })) as { failed: unknown[]; notes: { note: string }[] };
  if (r.failed.length) throw new Error(`恢复失败 ${JSON.stringify(r.failed)}`);
  return r.notes.map((x) => x.note);
};
const unitsOf = async (o: Made) => {
  await ensureStock(db);
  return (await db.select({ u: stockUnits }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.name), asc(stockUnits.seq))).map((r) => r.u);
};
/** 第几件（从 1 数起） */
const nthUnit = async (o: Made, ...ns: number[]) => {
  const list = await unitsOf(o);
  return ns.map((n) => list[n - 1]!.id);
};
const refund = (o: Made, unitIds: string[], amount: string, goods = false) => ok("POST", `/api/stock/refunds/${o.id}`, { amount, currency: "CNY", paidDay: "2026-12-03", unitIds, back: goods });
const extra = (unitId: string, amount: string) => ok("POST", `/api/stock/units/${unitId}/costs`, { kind: "other", amount, currency: "CNY", paidDay: "2026-12-03" });
const list = (unitIds: string[]) => ok("POST", "/api/stock/list", { unitIds, price: "199", channelIds: [channelId] });
const check = (unitIds: string[], state: "need" | "done") => ok("POST", "/api/stock/check", { unitIds, state });
/** 每一件的验货记号，和人动过它的记录 */
const checks = (...made: Made[]) => Promise.all(made.map(async (o) => Promise.all((await unitsOf(o)).map(async (u) => [u.seq, u.needsCheck, u.checkedAt?.toISOString() ?? "没验", ...(await db.select().from(stockMoves).where(eq(stockMoves.stockUnitId, u.id)).orderBy(asc(stockMoves.at))).map((m) => m.reason)].join(" ")))));
/** 「包裹和商品」里把件数改成几件再存 */
async function count(o: Made, quantity: number) {
  const v = (await ok("GET", `/api/orders/${o.id}/parcels`)).view;
  const it = v.items.find((x: { cancelled?: boolean }) => !x.cancelled);
  await ok("PUT", `/api/orders/${o.id}/parcels`, { expectedVersion: v.rowVersion, counts: [{ itemId: it.id, quantity }], parcels: v.parcels.map((p: { id: string }) => ({ id: p.id, items: [] })) });
  await ensureStock(db);
  expect((await unitsOf(o)).filter((u) => !u.surplus), "前提：件数改成了").toHaveLength(quantity);
}
/** 每张单的钱：实付、每一件的状态、成本和记在它上面的，包裹上的运费 */
async function look(...made: Made[]) {
  await ensureStock(db);
  expect(await reconcileStock(db), "对完账再对还有变化").toBe(false);
  const fees = await db.select().from(costEntries).orderBy(asc(costEntries.createdAt), asc(costEntries.id));
  const on = (id: string) => fees.filter((f) => f.scopeId === id).map((f) => `${f.kind === "deposit_refund" ? "退" : f.kind === "other" ? "另" : "运"}${Number(f.amount)}${f.note ? ` ${f.note}` : ""}`);
  return Promise.all(made.map(async (o) => ({
    实付: Number((await db.select().from(orders).where(eq(orders.id, o.id)))[0]!.amount),
    件: (await unitsOf(o)).map((u) => [u.seq, u.saleState, Number(u.costCny), ...on(u.id)].join(" ")),
    包裹: o.boxes.map(on),
  })));
}
/** 库存里所有件的成本加起来 */
const all = async () => {
  await ensureStock(db);
  return Number((await db.select().from(stockUnits)).reduce((n, u) => n + Number(u.costCny), 0).toFixed(2));
};
const feesOn = async (box: string) => (await db.select().from(costEntries).where(eq(costEntries.scopeId, box))).map((f) => Number(f.amount)).sort((a, b) => a - b);

describe("合着时把件数改少，再拆开：退款跟着自己那张单走", () => {
  for (const mine of ["保留的", "合掉的"]) for (const from of ["保留的", "合掉的"]) for (const kind of ["退款", "另外记的费用"]) {
    it(`${kind}记在${mine}那张，件数照${from}那张`, async () => {
      const [keep, drop] = [await order(), await order()];
      const [a, b] = mine === "保留的" ? [keep, drop] : [drop, keep];
      const [unit] = await nthUnit(a, 1);
      if (kind === "退款") await refund(a, [unit!], "20");
      else await extra(unit!, "20");
      await list(await nthUnit(b, 1));
      const was = await look(keep, drop);
      await merge(keep, [drop], from === "保留的" ? keep : drop);
      // 上架的那件留着，退过款的去掉，钱转到留着的上面
      await count(keep, 1);
      expect((await look(keep))[0]!.件).toEqual([expect.stringMatching(/^\d listed .*(退|另)20 /)]);
      await back(drop);
      // 件数是在保留的单上改少的：商品照的是它，它就只剩改过的件数
      const now = await look(keep, drop);
      const cut = from === "保留的" ? 0 : 1;
      expect(now[1 - cut]).toEqual(was[1 - cut]);
      expect(now[cut]!.实付).toBe(200);
      const money = (x: string[]) => x.flatMap((s) => s.match(/(退|另)20/g) ?? []);
      expect(money(now[cut]!.件), "钱还在自己那张单上").toEqual(money(was[cut]!.件));
    });
  }
});

describe("合着时件数改少，再拆开：各种记法", () => {
  it("改少又改回来：每张都和合并前一模一样", async () => {
    const [a, b] = [await order(), await order()];
    await refund(a, await nthUnit(a, 1), "20");
    await list(await nthUnit(b, 1));
    const was = await look(a, b);
    await merge(a, [b], b);
    await count(a, 1);
    await count(a, 2);
    await back(b);
    expect(await look(a, b)).toEqual(was);
  });

  for (const again of [false, true]) it(`退回商家的那件标着要验货，合着时件数改少又改回来${again ? "、又点了验货完成：照后来点的" : "：拆开后还标着"}`, async () => {
    const [a, b] = [await order(), await order()];
    const mine = await nthUnit(a, 1);
    await check(mine, "need");
    await refund(a, mine, "20", true);
    const [wasA, wasB] = (await checks(a, b)) as [string[], string[]];
    await merge(b, [a]);
    await count(b, 1);
    await count(b, 2);
    const stand = (await unitsOf(b)).filter((u) => u.saleState === "written_off");
    expect(stand.map((u) => [u.id === mine[0], u.needsCheck]), "前提：放回来的是新的一件，还标着要验货").toEqual([[false, true]]);
    if (again) await check([stand[0]!.id], "done");
    await back(a);
    const [nowA, nowB] = (await checks(a, b)) as [string[], string[]];
    expect(nowB, "留下的那张没有多出记号").toEqual(wasB);
    expect((await unitsOf(a))[0]).toMatchObject({ saleState: "written_off", needsCheck: !again, checkedAt: again ? expect.any(Date) : null });
    expect(nowA[1]).toBe(wasA[1]);
    if (again) expect(nowA[0]!.match(/标记需验货|出库：退回商家|验货完成/g)?.sort()).toEqual(["出库：退回商家", "标记需验货", "验货完成"].sort());
    else expect(nowA).toEqual(wasA);
  });

  it("一笔退款分在两件上，两件都去掉了：两份都回来", async () => {
    const [a, b] = [await order({ items: [[CUP, 3]] }), await order({ items: [[CUP, 3]] })];
    await refund(a, await nthUnit(a, 1, 2), "30");
    await list(await nthUnit(b, 1));
    const [wasA] = await look(a);
    await merge(b, [a]);
    await count(b, 1);
    await back(a);
    const [nowA, nowB] = await look(a, b);
    expect(nowA).toEqual(wasA);
    expect(nowB!.件).toEqual([expect.stringMatching(/^1 listed [\d.]+$/)]);
  });

  it("两张单都退过款：各归各的", async () => {
    const [a, b] = [await order(), await order()];
    await refund(a, await nthUnit(a, 1), "20");
    await refund(b, await nthUnit(b, 1), "30");
    const [wasA] = await look(a);
    await merge(b, [a]);
    await count(b, 1);
    await back(a);
    const [nowA, nowB] = await look(a, b);
    expect(nowA).toEqual(wasA);
    expect(nowB!.件).toEqual([expect.stringMatching(/ 退30/)]);
    expect(nowB!.件.join()).not.toMatch(/退20/);
  });

  it("合着时才记的退款：记在谁的件上，拆开就跟谁走", async () => {
    const [a, b] = [await order(), await order()];
    const [mine] = await nthUnit(a, 1);
    await extra(mine!, "5");
    await list(await nthUnit(b, 1));
    await merge(b, [a]);
    await refund(b, [mine!], "12");
    await count(b, 1);
    await back(a);
    const [nowA, nowB] = await look(a, b);
    expect(nowA!.件[0]).toMatch(/ 另5 退12$/);
    expect(nowB!.件).toEqual([expect.stringMatching(/^1 listed [\d.]+$/)]);
  });

  it("退回商家的还是退回商家，不变回库存；留下的那张以后件数改多，也不会多出一件退货", async () => {
    const [a, b] = [await order(), await order()];
    await refund(a, await nthUnit(a, 1), "20", true);
    await refund(b, await nthUnit(b, 1), "30");
    const was = await look(a, b);
    expect(was[0]!.件[0], "前提：退回商家了").toMatch(/ written_off .*退20/);
    await merge(b, [a]);
    await count(b, 1);
    await back(a);
    expect((await look(a))[0]).toEqual(was[0]);
    await count(b, 2);
    expect(await look(a, b)).toEqual(was);
  });

  it("商品照的那张先拆走：还合着的那张退过款的件，不把保留的单退回商家的那件挤掉", async () => {
    const [a, b, c] = [await order(), await order(), await order()];
    await refund(a, await nthUnit(a, 2), "20", true);
    await refund(c, await nthUnit(c, 1), "30");
    const was = await look(a, b, c);
    await merge(a, [b, c], b);
    await back(b);
    expect((await look(a))[0]!.件, "两件：一件退回商家，一件是另一张退过款的").toEqual([expect.stringMatching(/ unlisted .*退30/), expect.stringMatching(/ written_off .*退20/)]);
    await back(c);
    expect(await look(a, b, c)).toEqual(was);
  });

  it("商品照的那张先拆走，保留的单只有一件、又退回商家了：还合着的那张退的款先算在这一件上，不多出一件来", async () => {
    const [a, b, c] = [await order({ items: [[CUP, 1]] }), await order(), await order({ items: [[CUP, 1]] })];
    await refund(a, await nthUnit(a, 1), "20", true);
    await refund(c, await nthUnit(c, 1), "30");
    const was = await look(a, b, c);
    await merge(a, [b, c], b);
    await back(b);
    expect((await look(a))[0]!.件).toEqual([expect.stringMatching(/^1 written_off .*退20 退30/)]);
    await back(c);
    expect(await look(a, b, c)).toEqual(was);
  });

  for (const goods of [true, false]) it(`商品照的那张先拆走，还合着的那张那件上着架、没有空位子：都拆开后，保留的单${goods ? "退回商家的那件还是退回商家" : "两件退的款还是各记各的"}`, async () => {
    const [a, b, c] = [await order(), await order({ items: [[CUP, 3]] }), await order({ items: [[CUP, 1]] })];
    await refund(a, await nthUnit(a, 1), "10");
    await refund(a, await nthUnit(a, 2), "20", goods);
    await list(await nthUnit(c, 1));
    const was = await look(a, b, c);
    await merge(a, [b, c], b);
    const whole = await all();
    await back(b);
    expect(await all(), "拆出来的那张 200，加上原来的").toBeGreaterThanOrEqual(whole);
    await back(c);
    expect(await look(a, b, c)).toEqual(was);
  });

  for (const state of ["need", "done"] as const) it(`商品照的那张先拆走，保留的单只有一件、${state === "done" ? "验过货" : "标着要验货"}，被还合着的那张上着架的件占了位子：那张也拆开，记号和记录都回来`, async () => {
    const [a, b, c] = [await order({ items: [[CUP, 1]] }), await order({ items: [[CUP, 3]] }), await order({ items: [[CUP, 1]] })];
    await check(await nthUnit(a, 1), state);
    await list(await nthUnit(c, 1));
    const was = [await look(a, b, c), await checks(a, b, c)];
    await merge(a, [b, c], b);
    await back(b);
    expect((await look(a))[0]!.件).toEqual([expect.stringMatching(/ listed 200$/)]);
    await back(c);
    expect([await look(a, b, c), await checks(a, b, c)]).toEqual(was);
  });

  for (const money of [true, false]) it(`商品照的那张先拆走，还合着的那张的件验过货${money ? "、也退过款" : ""}，保留的单没有空位子：那张也拆开，记号和记录都回来`, async () => {
    const [a, b, c] = [await order({ items: [[CUP, 1]] }), await order({ items: [[CUP, 3]] }), await order({ items: [[CUP, 1]] })];
    await list(await nthUnit(a, 1));
    await check(await nthUnit(c, 1), "done");
    if (money) await refund(c, await nthUnit(c, 1), "30");
    const was = [await look(a, b, c), await checks(a, b, c)];
    await merge(a, [b, c], b);
    await back(b);
    expect((await look(a))[0]!.件).toEqual([expect.stringMatching(money ? /^1 listed 170 退30/ : /^1 listed 200$/)]);
    await back(c);
    expect([await look(a, b, c), await checks(a, b, c)]).toEqual(was);
  });

  for (const state of ["need", "done"] as const) it(`商品照的那张先拆走，还合着的那张有一件${state === "done" ? "验过货" : "标着要验货"}、合着时又退回了商家，保留的单没有空位子：那张也拆开，记号和记录都回来`, async () => {
    const [a, b, c] = [await order({ items: [[LAMP, 1]] }), await order({ items: [[CUP, 5]] }), await order()];
    await refund(a, await nthUnit(a, 1), "20", true);
    const [one, two] = await nthUnit(c, 1, 2);
    await extra(one!, "14");
    await extra(two!, "8");
    await check([two!], state);
    const [wasA, wasB, [first, second]] = (await checks(a, b, c)) as [string[], string[], string[]];
    await merge(a, [b, c], b);
    await refund(a, [two!], "10", true);
    await back(b);
    expect((await unitsOf(a)).map((u) => u.id), "前提：没有空位子，这件去掉了").not.toContain(two);
    await back(c);
    expect(await checks(a, b, c), "和合并前一样，只多合着时退回商家的那一条").toEqual([wasA, wasB, [first, `${second} 出库：退回商家`]]);
    expect((await look(c))[0]!.件[1]).toMatch(/^2 written_off .*另8 退10$/);
  });

  it("验过货的那张永久删除了，保留的单又没有空位子：记号留不下，恢复完说一声", async () => {
    const [a, b, c] = [await order({ items: [[CUP, 1]] }), await order({ items: [[CUP, 3]] }), await order({ items: [[CUP, 1]] })];
    await list(await nthUnit(a, 1));
    await check(await nthUnit(c, 1), "done");
    await merge(a, [b, c], b);
    const [gone] = await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, c.id));
    await ok("POST", "/api/trash/purge", { ids: [gone!.id] });
    expect((await back(b)).join()).toMatch(/「DEMO 保温杯 480ml」有一件标过验货，保留的单没有空位子了，这个记号没留下/);
    expect((await look(a))[0]!.件).toEqual([expect.stringMatching(/ listed 200$/)]);
  });

  it("商品照的那张拆走：永久删除了的那张的退款、分在包裹里的货，都留给保留的单", async () => {
    const [a, b] = [await order(), await order({ boxes: [{ no: T1, fee: "12" }] })];
    const c = await order({ boxes: [{ no: T2, fee: "30", put: [[CUP, 1]] }] });
    await refund(c, await nthUnit(c, 1), "20");
    const was = await look(b);
    await merge(a, [b, c], b);
    const [gone] = await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, c.id));
    await ok("POST", "/api/trash/purge", { ids: [gone!.id] });
    await back(b);
    expect(await look(b)).toEqual(was);
    expect((await look(a))[0]!.件.join()).toMatch(/ 退20/);
    expect(await feesOn(c.boxes[0]!)).toEqual([30]);
  });

  for (const first of [0, 1] as const) it(`三张合在一起，商品照第二张的，先拆${first ? "第三" : "第二"}张：还合着的那张的退款不跟着走`, async () => {
    const [a, b, c] = [await order(), await order(), await order()];
    await refund(c, await nthUnit(c, 1), "20");
    const was = await look(a, b, c);
    await merge(a, [b, c], b);
    await back(first ? c : b);
    if (first) expect(await look(c)).toEqual([was[2]]);
    else {
      const [nowA, nowB] = await look(a, b);
      expect(nowB).toEqual(was[1]);
      expect(nowA!.件.filter((x) => x.includes("退20"))).toHaveLength(1);
    }
    await back(first ? b : c);
    expect(await look(a, b, c)).toEqual(was);
  });
});

describe("两张单共用一个包裹，又一起合进第三张：先拆出一张，运费不少", () => {
  for (const [what, own] of [["运费不一样", "50"], ["记过同一笔运费", "30"], ["没记过运费", undefined]] as const) for (const first of [0, 1] as const) {
    it(`保留的那张${what}，先拆共用包裹的${first ? "后" : "前"}一张`, async () => {
      const one: Item[] = [[CUP, 1]];
      const a = await order({ items: one, amount: "100", boxes: [{ no: T1, legs: 3, ...(own ? { fee: own } : {}) }] });
      const b = await order({ items: one, amount: "100", boxes: [{ no: T1, fee: "30" }] });
      const c = await order({ items: one, amount: "100", share: b.boxes });
      const [box, shared] = [a.boxes[0]!, b.boxes[0]!];
      const mine = own ? [Number(own)] : [];
      const was = await look(a, b, c);
      await merge(a, [b, c]);
      const whole = await all();
      expect(whole, "前提：整单 = 买的钱 + 每笔运费算一次").toBe(100 + 30 + (own === "50" ? 50 : 0));
      await back(first ? c : b);
      expect([await feesOn(shared), await feesOn(box)], "共用的包裹带着自己的运费走，保留的留着自己的").toEqual([[30], mine]);
      expect(await all(), "拆出来的那张 100，加上原来的").toBeGreaterThanOrEqual(whole + 100);
      await back(first ? b : c);
      expect(await look(a, b, c)).toEqual(was);
    });
  }
});

describe("已取消的包裹不带过来，它的运费先挂在留下的包裹上：不跟着别的单走", () => {
  const T3 = "JD9360000003";
  it("挂在保留的单自己的包裹上，别的单先拆走也还在", async () => {
    const a = await order({ boxes: [{ no: T1, id: 9 }] });
    const b = await order({ boxes: [{ no: T2, id: 5, fee: "30", stage: "cancelled" }] });
    const c = await order({ boxes: [{ no: T3, id: 1 }] });
    const was = await look(a, b, c);
    await merge(a, [b, c]);
    await back(c);
    expect(await look(c)).toEqual([was[2]]);
    expect(await feesOn(a.boxes[0]!)).toEqual([30]);
    await back(b);
    expect(await look(a, b, c)).toEqual(was);
  });

  for (const [ownFirst, id] of [[true, 1], [true, 9], [false, 1], [false, 9]] as const) it(`保留的单有一个自己的包裹、一个和第三张单共用的（自己的${ownFirst ? "先" : "后"}建、编号排在${id < 5 ? "前" : "后"}面）：运费挂在自己的上，没合进来的第三张成本不变；拆开都回到原样`, async () => {
    const [own, both]: Box[] = [{ no: T1, id }, { no: T2, id: 5, fee: "10" }];
    const a = await order({ items: [[CUP, 1]], amount: "100", boxes: ownFirst ? [own!, both!] : [both!, own!] });
    const shared = a.boxes[ownFirst ? 1 : 0]!;
    const mine = a.boxes[ownFirst ? 0 : 1]!;
    const c = await order({ items: [[LAMP, 1]], amount: "100", share: [shared] });
    const b = await order({ items: [[CUP, 1]], amount: "100", boxes: [{ no: T3, id: 7, fee: "30", stage: "cancelled" }] });
    const was = await look(a, b, c);
    const whole = await all();
    await merge(a, [b]);
    expect([await feesOn(mine), await feesOn(shared)]).toEqual([[30], [10]]);
    expect(await look(c), "没合进来的那张").toEqual([was[2]]);
    expect(await all(), "合进来的那张整单取消了，没有货；它的运费算进来了").toBe(whole + 30);
    await back(b);
    expect(await look(a, b, c)).toEqual(was);
  });

  it("保留的单有两个自己的包裹：挂在先建的那个上，不看编号", async () => {
    const a = await order({ boxes: [{ no: T1, id: 9 }, { no: T2, id: 1 }] });
    const b = await order({ boxes: [{ no: T3, id: 5, fee: "30", stage: "cancelled" }] });
    const was = await look(a, b);
    await merge(a, [b]);
    expect(await Promise.all(a.boxes.map(feesOn))).toEqual([[30], []]);
    await back(b);
    expect(await look(a, b)).toEqual(was);
  });

  it("保留的单有一个已取消的包裹、一个还在走的：挂在还在走的上", async () => {
    const a = await order({ boxes: [{ no: T1, id: 1, stage: "cancelled" }, { no: T2, id: 9 }] });
    const b = await order({ boxes: [{ no: T3, id: 5, fee: "30", stage: "cancelled" }] });
    const was = await look(a, b);
    await merge(a, [b]);
    expect(await Promise.all(a.boxes.map(feesOn))).toEqual([[], [30]]);
    await back(b);
    expect(await look(a, b)).toEqual(was);
  });

  it("保留的单只有一个和第三张单共用的，别的单还带来了一个：先挂保留的单自己的", async () => {
    const b = await order({ boxes: [{ no: T1, id: 1 }] });
    const c = await order({ items: [[LAMP, 1]], boxes: [{ no: T2, id: 5, fee: "10" }] });
    const a = await order({ share: c.boxes });
    const d = await order({ boxes: [{ no: T3, id: 7, fee: "30", stage: "cancelled" }] });
    const was = await look(a, b, c, d);
    await merge(a, [b, d]);
    expect([await feesOn(c.boxes[0]!), await feesOn(b.boxes[0]!)]).toEqual([[10, 30], []]);
    await back(b, d);
    expect(await look(a, b, c, d)).toEqual(was);
  });

  it("挂着的那个跟着拆走了，还合着的单也带来了一个、建得更早：回到保留的单自己的上", async () => {
    const [c, e] = [await order({ boxes: [{ no: T1, id: 1, legs: 3 }] }), await order({ boxes: [{ no: T2, id: 2 }] })];
    const a = await order({ boxes: [{ no: T1, id: 9 }] });
    const d = await order({ boxes: [{ no: T3, id: 7, fee: "30", stage: "cancelled" }] });
    const was = await look(a, c, e, d);
    await merge(a, [c, e, d]);
    expect(await feesOn(c.boxes[0]!), "前提：合着时挂在先建的那个上").toEqual([30]);
    await back(c);
    expect([await feesOn(a.boxes[0]!), await feesOn(e.boxes[0]!)]).toEqual([[30], []]);
    await back(e, d);
    expect(await look(a, c, e, d)).toEqual(was);
  });

  it("保留的单自己没有包裹，挂着的那个拆走的单也用着：换到只有保留的单用的那个上", async () => {
    const [c, a] = [await order({ items: [[LAMP, 1]], boxes: [{ no: T1, id: 1, legs: 3 }] }), await order()];
    const b = await order({ boxes: [{ no: T1, id: 5 }] });
    const e = await order({ boxes: [{ no: T2, id: 9 }] });
    const d = await order({ boxes: [{ no: T3, id: 7, fee: "30", stage: "cancelled" }] });
    const was = await look(a, b, c, e, d);
    await merge(a, [b, c, e, d]);
    expect(await feesOn(c.boxes[0]!), "前提：合着时挂在先建的那个上").toEqual([30]);
    await back(c);
    expect([await look(c), await feesOn(e.boxes[0]!)]).toEqual([[was[2]], [30]]);
    await back(b, e, d);
    expect(await look(a, b, c, e, d)).toEqual(was);
  });

  it("保留的单的包裹都并进了别的单的，那一张先拆走：运费回到保留的单独用的那个上，不挂到共用的上", async () => {
    const T4 = "JD9360000004";
    const b = await order({ items: [[LAMP, 1]], boxes: [{ no: T1, id: 1, fee: "10" }] });
    const a = await order({ items: [[CUP, 1]], boxes: [{ no: T2, id: 9 }], share: b.boxes });
    const c = await order({ items: [[CUP, 1]], boxes: [{ no: T1, id: 2, legs: 3 }, { no: T2, id: 3, legs: 3 }] });
    const d = await order({ items: [[CUP, 1]], boxes: [{ no: T4, id: 7, fee: "30", stage: "cancelled" }] });
    const was = await look(a, b, c, d);
    await merge(a, [b, c, d]);
    await back(c);
    expect([await feesOn(a.boxes[0]!), await feesOn(c.boxes[0]!)], "独用的；拆走的那张和保留的单都还用着的，只剩它自己那笔").toEqual([[30], [10]]);
    await back(b);
    expect([await feesOn(a.boxes[0]!), await feesOn(b.boxes[0]!)], "独用的、共用的").toEqual([[30], [10]]);
    expect(await look(b, c)).toEqual([was[1], was[2]]);
    await back(d);
    expect(await look(a, b, c, d)).toEqual(was);
  });

  it("保留的单的包裹并进了别的单的：那一张先拆走，运费跟着保留的单自己的包裹回来", async () => {
    const a = await order({ boxes: [{ no: T1, id: 9 }] });
    const b = await order({ boxes: [{ no: T2, id: 5, fee: "30", stage: "cancelled" }] });
    const c = await order({ boxes: [{ no: T1, id: 1, legs: 3, fee: "12" }] });
    const was = await look(a, b, c);
    await merge(a, [b, c]);
    expect(await feesOn(c.boxes[0]!), "前提：合着时都在一个包裹上").toEqual([12, 30]);
    await back(c);
    expect(await look(c)).toEqual([was[2]]);
    expect(await feesOn(a.boxes[0]!)).toEqual([30]);
    await back(b);
    expect(await look(a, b, c)).toEqual(was);
  });

  it("那张已取消的永久删除了：运费从此是保留的单的，另一张拆走带不走", async () => {
    const a = await order({ boxes: [{ no: T1, id: 9 }] });
    const b = await order({ boxes: [{ no: T2, id: 5, fee: "30", stage: "cancelled" }] });
    const c = await order({ boxes: [{ no: T1, id: 1, legs: 3, fee: "12" }] });
    const was = await look(c);
    await merge(a, [c, b]);
    const [gone] = await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, b.id));
    await ok("POST", "/api/trash/purge", { ids: [gone!.id] });
    await back(c);
    expect(await look(c)).toEqual(was);
    expect(await feesOn(a.boxes[0]!)).toEqual([30]);
  });
});

describe("几个没单号的包裹对几个单号：运费不对调", () => {
  const GUESS = expect.stringMatching(/看不出是哪个单号/);
  it("记过同一笔运费的配成一对，不看哪个编号在前", async () => {
    const a = await order({ boxes: [{ no: null, id: 11, fee: "30" }, { no: null, id: 12, fee: "50" }] });
    const b = await order({ boxes: [{ no: T1, id: 21, fee: "50" }, { no: T2, id: 22, fee: "30" }] });
    const was = await look(a, b);
    const notes = await merge(a, [b]);
    expect(await Promise.all(b.boxes.map(feesOn))).toEqual([[50], [30]]);
    expect(await all(), "两笔各算一次").toBe(200 + 80);
    expect(notes).not.toContainEqual(GUESS);
    expect(notes).not.toContainEqual(expect.stringMatching(/说不准/));
    await back(b);
    expect(await look(a, b)).toEqual(was);
  });

  it("只有一个单号记过运费：也认得出是哪一个，不会多算一笔", async () => {
    const a = await order({ boxes: [{ no: null, id: 11, fee: "30" }, { no: null, id: 12, fee: "50" }] });
    const b = await order({ boxes: [{ no: T1, id: 21, fee: "50" }, { no: T2, id: 22 }] });
    await merge(a, [b]);
    expect(await Promise.all(b.boxes.map(feesOn))).toEqual([[50], [30]]);
    expect(await all()).toBe(200 + 80);
  });

  it("单号自己记着另一笔运费的，不是它：配给没记过运费的那个", async () => {
    const a = await order({ boxes: [{ no: null, id: 11 }, { no: null, id: 12, fee: "30" }] });
    const b = await order({ boxes: [{ no: T1, id: 21, fee: "50" }, { no: T2, id: 22 }] });
    const notes = await merge(a, [b]);
    expect(await Promise.all(b.boxes.map(feesOn))).toEqual([[50], [30]]);
    expect(notes).not.toContainEqual(GUESS);
  });

  it("分过商品的，照里面装的是什么配", async () => {
    const items: Item[] = [[CUP, 1], [LAMP, 1]];
    const a = await order({ items, boxes: [{ no: null, id: 11, fee: "30", put: [[CUP, 1]] }, { no: null, id: 12, fee: "50", put: [[LAMP, 1]] }] });
    const b = await order({ items, boxes: [{ no: T1, id: 21, put: [[LAMP, 1]] }, { no: T2, id: 22, put: [[CUP, 1]] }] });
    const was = await look(a, b);
    const notes = await merge(a, [b]);
    expect(await Promise.all(b.boxes.map(feesOn))).toEqual([[50], [30]]);
    expect(notes).not.toContainEqual(GUESS);
    await back(b);
    expect(await look(a, b)).toEqual(was);
  });

  it("什么都看不出：先录入的对先录入的，说清哪个单号上算了多少；拆开还是各归各的", async () => {
    const a = await order({ boxes: [{ no: null, id: 12, fee: "30" }, { no: null, id: 11, fee: "50" }] });
    const b = await order({ boxes: [{ no: T1, id: 21 }, { no: T2, id: 22 }] });
    const was = await look(a, b);
    const notes = await merge(a, [b]);
    expect(await Promise.all(b.boxes.map(feesOn))).toEqual([[30], [50]]);
    const guess = new RegExp(`${T1} 上算了转运费 30 CNY.*${T2} 上算了转运费 50 CNY`);
    expect(notes).toContainEqual(expect.stringMatching(guess));
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "order.merge")))[0]!.summary, "操作记录里也写着，以后还找得到").toMatch(guess);
    expect(await all()).toBe(200 + 80);
    await back(b);
    expect(await look(a, b)).toEqual(was);
  });

  it("一个没单号的对两个单号：说一声先算在哪个上", async () => {
    const a = await order({ boxes: [{ no: null, id: 11, fee: "30" }] });
    const b = await order({ boxes: [{ no: T2, id: 22 }, { no: T1, id: 21 }] });
    expect(await merge(a, [b])).toContainEqual(expect.stringMatching(new RegExp(`看不出是哪个单号.*${T2} 上算了转运费 30 CNY`)));
    expect(await feesOn(b.boxes[0]!)).toEqual([30]);
  });

  it("运费一样的，对调了也没有差别：不啰嗦", async () => {
    const a = await order({ boxes: [{ no: null, id: 11, fee: "30" }, { no: null, id: 12, fee: "30" }] });
    const b = await order({ boxes: [{ no: T1, id: 21 }, { no: T2, id: 22 }] });
    expect(await merge(a, [b])).not.toContainEqual(GUESS);
    expect(await Promise.all(b.boxes.map(feesOn))).toEqual([[30], [30]]);
  });
});
