/**
 * 记在已取消包裹上的费用（v3.18.6）：钱已经花了，一律按这一单剩下的货分，不跟着货怎么选包裹变。
 * 以前要有「没选包裹」的货才算进成本，货都选好了，这笔钱就从成本里不见了。
 * 每一步都把页面上那句提示（feeGoesTo）、一件货详情里列的费用、真的分到了哪几件，放在一起比。数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { feeGoesTo, looseShares, type ParcelsView } from "../../shared/domain/parcels.ts";
import { itemParcels } from "../../src/lib/orderDrawer.ts";
import { addParcel, bodyOf, formOf, setCount, setNumber, type ParcelsForm } from "../../src/lib/parcelsForm.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { consolidationPackages, consolidations, costEntries, orderItems, orderPackages, orders, packageLegs, packages, salesChannels, stockMoves, stockUnits } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { COST_MOVE, ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const [CUP, LAMP] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"] as const;
let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(() => client.exec("truncate orders, packages, consolidations, cost_entries, sales, deleted_shipments, audit_logs cascade"));

const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 200)}`);
  return r.json;
};
/** 一张实付 200 的单；boxes 是几个新包裹，share 是和别的单共用的 */
async function order(items: [name: string, quantity: number][], boxes: number, share: string[] = []) {
  const orderNo = `250-9370001-${String(1_000_000 + ++n)}`;
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "CNY", amount: "200" }).returning();
  await db.insert(orderItems).values(items.map(([name, quantity]) => ({ orderId: row!.id, name, quantity })));
  const ids: string[] = [];
  for (let k = 0; k < boxes; k++) {
    const trackingNo = `JD937${String(++n).padStart(7, "0")}`;
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo, stage: "in_transit", createdAt: new Date(Date.UTC(2026, 11, 1, 0, n)) }).returning();
    await db.insert(packageLegs).values({ packageId: p!.id, seq: 1, carrier: "京东", trackingNo, stage: "in_transit" });
    ids.push(p!.id);
  }
  for (const packageId of [...ids, ...share]) await db.insert(orderPackages).values({ orderId: row!.id, packageId });
  await refreshOrderStatus(db, row!.id);
  return { id: row!.id, boxes: [...ids, ...share] };
}
type Made = Awaited<ReturnType<typeof order>>;
const viewOf = async (o: Made): Promise<ParcelsView> => (await ok("GET", `/api/orders/${o.id}/parcels`)).view;
const fee = (box: string, amount = "80") => ok("POST", `/api/packages/${box}/costs`, { kind: "forwarding_fee", amount, currency: "CNY", paidDay: "2026-12-03" });
const stage = (box: string, toStage: string) => ok("POST", `/api/packages/${box}/correct-stage`, { toStage, reason: "DEMO" });
/** 在「包裹和商品」里改了再存，用的是页面自己的表单 */
async function edit(o: Made, change: (view: ParcelsView, form: ParcelsForm, id: (name: string) => string) => ParcelsForm) {
  const view = await viewOf(o);
  const body = bodyOf(view, change(view, formOf(view), (name) => view.items.find((i) => i.name === name)!.id));
  if (!body.ok) throw new Error(`前提不成立 ${body.message}`);
  await ok("PUT", `/api/orders/${o.id}/parcels`, body.body);
}
/** 这一样在每个包裹里几件，照 boxes 的次序；没写满的就是没选包裹 */
const put = (o: Made, name: string, ...counts: number[]) => edit(o, (_, form, id) => ({ ...form, put: { ...form.put, [id(name)]: Object.fromEntries(o.boxes.map((box, k) => [box, counts[k] ?? 0])) } }));
const unitsOf = async (o: Made) => {
  await ensureStock(db);
  expect(await reconcileStock(db), "对完账再对还有变化").toBe(false);
  return (await db.select({ u: stockUnits }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.name), asc(stockUnits.seq))).map((r) => r.u);
};
const total = (list: Awaited<ReturnType<typeof unitsOf>>) => Number(list.filter((u) => !u.surplus).reduce((s, u) => s + Number(u.costCny), 0).toFixed(2));

/** 一件的详情：列了哪些费用；各笔的人民币加起来就是这一件的成本 */
async function detail(id: string) {
  const { unit, costLines } = (await ok("GET", `/api/stock/units/${id}`)) as { unit: { cost: { total: string } }; costLines: { label: string; detail: string; cny: string | null }[] };
  expect(costLines.reduce((s, l) => s + Math.round(Number(l.cny ?? 0) * 100), 0), "详情里的来源加起来").toBe(Math.round(Number(unit.cost.total) * 100));
  return costLines.filter((l) => l.label === "转运费").map((l) => l.detail);
}
/** 只有 box 上记着一笔时：提示说的、详情里列的、真的分到的，是同样几件。返回那句提示的代号和这一单的成本。 */
async function agree(o: Made, box: string) {
  const says = feeGoesTo(await viewOf(o), box);
  const list = (await unitsOf(o)).filter((u) => !u.surplus);
  const should = list.filter((u) => (says === "own" ? u.packageId === box : says === "loose" ? !u.packageId : says === "rest"));
  const carry = list.filter((u) => Number(u.feesCny) !== 0);
  expect(carry.map((u) => u.id), `提示说的是 ${says}`).toEqual(should.map((u) => u.id));
  for (const u of list) expect((await detail(u.id)).length, `第 ${u.seq} 件的详情`).toBe(Number(carry.includes(u)));
  // 说「没算进哪一件」的，几张单里真的一件都没分到；说分给别的单的，那边真的有
  const anywhere = (await db.select({ fees: stockUnits.feesCny }).from(stockUnits).where(eq(stockUnits.surplus, false))).some((u) => Number(u.fees) !== 0);
  expect(anywhere, `提示说的是 ${says}`).toBe(says !== "none" && says !== "off");
  return [says, total(list)] as const;
}
async function sell(unitId: string) {
  const [ch] = await db.insert(salesChannels).values({ name: "DEMO 取消", nameKey: "demo 取消" }).onConflictDoUpdate({ target: salesChannels.nameKey, set: { name: "DEMO 取消" } }).returning();
  await ok("POST", "/api/sales", { unitIds: [unitId], price: "300", channelId: ch!.id });
}
const profitOf = async (unitId: string) => ((await ok("GET", `/api/stock/units/${unitId}`)) as { sales: { profit: string }[] }).sales.map((s) => s.profit);
const costs = async (o: Made) => (await unitsOf(o)).map((u) => [u.id, Number(u.costCny)]);

describe("包裹取消前后、货怎么选包裹，这笔费用都在成本里", () => {
  it("没分过货，两个都在途：把记着费用的那个标成已取消", async () => {
    const a = await order([[CUP, 3]], 2);
    await fee(a.boxes[1]!);
    expect(await agree(a, a.boxes[1]!)).toEqual(["loose", 280]);
    await stage(a.boxes[1]!, "cancelled");
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
  });

  it("分过货：取消以后，里面那件放进补发的新包裹", async () => {
    const a = await order([[CUP, 3]], 2);
    await put(a, CUP, 2, 1);
    await fee(a.boxes[1]!);
    expect(await agree(a, a.boxes[1]!)).toEqual(["own", 280]);
    await stage(a.boxes[1]!, "cancelled");
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
    const was = await costs(a);
    await edit(a, (view, form, id) => setCount(view, setCount(view, setNumber(addParcel(view, form, "new"), "new", "JD9379000001"), id(CUP), a.boxes[1]!, 0), id(CUP), "new", 1));
    const added = (await viewOf(a)).parcels.filter((p) => !a.boxes.includes(p.id));
    expect(added.map((p) => p.items.map((x) => x.quantity)), "前提：放进新包裹了").toEqual([[1]]);
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
    expect(await costs(a), "每一件的成本也不变").toEqual(was);
  });

  it("一件改成没选包裹，再选回去", async () => {
    const a = await order([[CUP, 3]], 2);
    await fee(a.boxes[1]!);
    await stage(a.boxes[1]!, "cancelled");
    const was = await costs(a);
    await put(a, CUP, 2);
    expect((await unitsOf(a)).filter((u) => !u.packageId), "前提：有一件没选包裹").toHaveLength(1);
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
    expect(await costs(a)).toEqual(was);
    await put(a, CUP, 3);
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
    expect(await costs(a)).toEqual(was);
  });

  it("卖出以后再挪：那件的成本、利润不变", async () => {
    const a = await order([[CUP, 3]], 2);
    await fee(a.boxes[1]!);
    await stage(a.boxes[1]!, "cancelled");
    await put(a, CUP, 2);
    const sold = (await unitsOf(a)).find((u) => !u.packageId)!.id;
    await sell(sold);
    const was = [await costs(a), await profitOf(sold)];
    expect(was[1], "300 − 货 66.66 − 费用 26.66").toEqual(["206.68"]);
    await put(a, CUP, 3);
    expect((await unitsOf(a)).every((u) => u.packageId), "前提：都放进包裹了").toBe(true);
    expect([await costs(a), await profitOf(sold)]).toEqual(was);
  });

  it("两张单共用的已取消包裹：各单分到多少不变，加起来也不变", async () => {
    const a = await order([[CUP, 3]], 2);
    const b = await order([[LAMP, 2]], 1, [a.boxes[1]!]);
    await fee(a.boxes[1]!);
    await stage(a.boxes[1]!, "cancelled");
    const read = async () => [await agree(a, a.boxes[1]!), await agree(b, a.boxes[1]!)];
    const was = await read();
    expect(was, "两张单货值一样，一人一半").toEqual([["rest", 240], ["rest", 240]]);
    await put(a, CUP, 2);
    expect(await read()).toEqual(was);
    await put(b, LAMP, 1);
    expect(await read()).toEqual(was);
  });
});

describe("标成已取消，再撤销", () => {
  const state = async (o: Made) => (await unitsOf(o)).map((u) => [u.id, u.packageId, u.place, u.saleState, u.itemCostCny, u.feesCny, u.costCny, u.surplus]);

  it("卖出的那件还留在取消的包裹里：也算剩下的货，成本变动留记录；撤销以后和取消前一样", async () => {
    const a = await order([[CUP, 3]], 2);
    await put(a, CUP, 2, 1);
    await fee(a.boxes[1]!);
    const sold = (await unitsOf(a)).find((u) => u.packageId === a.boxes[1])!.id;
    await sell(sold);
    const [was, profit] = [await state(a), await profitOf(sold)];
    const moves = async () => (await db.select().from(stockMoves).where(eq(stockMoves.stockUnitId, sold))).filter((m) => m.reason === COST_MOVE).map((m) => [Number(m.from), Number(m.to)]);
    expect(await moves()).toEqual([]);

    await stage(a.boxes[1]!, "cancelled");
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
    const [before, after] = [was.find((u) => u[0] === sold)!, (await state(a)).find((u) => u[0] === sold)!].map((u) => Number(u[6]));
    expect(before! - after!, "原来一件背 80，现在三件一起分").toBeCloseTo(53.33, 1);
    expect(await moves()).toEqual([[before, after]]);

    await stage(a.boxes[1]!, "in_transit");
    expect(await agree(a, a.boxes[1]!)).toEqual(["own", 280]);
    expect([await state(a), await profitOf(sold)]).toEqual([was, profit]);
    expect(await moves()).toEqual([[before, after], [after, before]]);
  });

  it.each([["没分过货", null], ["都在留下的那个里", [3, 0]], ["有一件没选包裹", [1, 1]]] as const)("%s：撤销以后和取消前一样", async (_, share) => {
    const a = await order([[CUP, 3]], 2);
    if (share) await put(a, CUP, ...share);
    await fee(a.boxes[1]!);
    const was = await state(a);
    await stage(a.boxes[1]!, "cancelled");
    expect(await agree(a, a.boxes[1]!)).toEqual(["rest", 280]);
    await stage(a.boxes[1]!, "in_transit");
    expect(await state(a)).toEqual(was);
  });
});

describe("不该动的照旧", () => {
  it("几张单共用的已取消包裹，分不尽的零头：每一件的来源加起来是它的成本，几张加起来一分不差", async () => {
    const a = await order([[CUP, 3]], 2);
    const b = await order([[LAMP, 2]], 1, [a.boxes[1]!]);
    const c = await order([[CUP, 1], [LAMP, 1]], 1, [a.boxes[1]!]);
    await fee(a.boxes[1]!, "100.01");
    await stage(a.boxes[1]!, "cancelled");
    const sums: number[] = [];
    for (const o of [a, b, c]) sums.push((await agree(o, a.boxes[1]!))[1]);
    expect(sums.reduce((s, x) => s + Math.round(x * 100), 0)).toBe(70_001);
  });

  it("整单取消：不算进任何一件，改回来又算上", async () => {
    const a = await order([[CUP, 3]], 1);
    await fee(a.boxes[0]!);
    await stage(a.boxes[0]!, "cancelled");
    expect(await agree(a, a.boxes[0]!)).toEqual(["off", 0]);
    await stage(a.boxes[0]!, "in_transit");
    expect(await agree(a, a.boxes[0]!)).toEqual(["own", 280]);
  });

  it("共用的包裹取消了，其中一张单整单取消：都算在另一张上", async () => {
    const a = await order([[CUP, 3]], 2);
    const b = await order([[LAMP, 2]], 0, [a.boxes[1]!]);
    await fee(a.boxes[1]!);
    await stage(a.boxes[1]!, "cancelled");
    expect([await agree(a, a.boxes[1]!), await agree(b, a.boxes[1]!)]).toEqual([["rest", 280], ["offOthers", 0]]);
  });

  it("没取消、只是还没放货的包裹：记着，没算进哪一件", async () => {
    const a = await order([[CUP, 3]], 2);
    await put(a, CUP, 3, 0);
    await fee(a.boxes[1]!);
    expect(await agree(a, a.boxes[1]!)).toEqual(["none", 200]);
  });

  it("记在箱子上的整箱费用：箱里取消了的那个包裹，不替别处的货分", async () => {
    const a = await order([[CUP, 3]], 1);
    const b = await order([[LAMP, 2]], 2);
    await put(b, LAMP, 2, 0);
    const [box] = await db.insert(consolidations).values({ forwarder: "DEMO 转运" }).returning();
    for (const packageId of [a.boxes[0]!, b.boxes[1]!]) await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId, role: "inbound" });
    await stage(b.boxes[1]!, "cancelled");
    await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "consolidation", scopeId: box!.id, amount: "80", currency: "CNY", paidAt: new Date(Date.UTC(2026, 11, 3)) });
    expect([total(await unitsOf(a)), total(await unitsOf(b))]).toEqual([280, 200]);
    for (const [o, lines] of [[a, 1], [b, 0]] as const) for (const u of await unitsOf(o)) expect(await detail(u.id)).toHaveLength(lines);
  });

  it("箱里的包裹还没选里面是哪几件：整箱费用分给没选包裹的，详情里也列着这一笔", async () => {
    const a = await order([[CUP, 3]], 2);
    await put(a, CUP, 2, 0);
    const [box] = await db.insert(consolidations).values({ forwarder: "DEMO 转运" }).returning();
    await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId: a.boxes[1]!, role: "inbound" });
    await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "consolidation", scopeId: box!.id, amount: "80", currency: "CNY", paidAt: new Date(Date.UTC(2026, 11, 3)) });
    const list = await unitsOf(a);
    expect(total(list)).toBe(280);
    for (const u of list) expect((await detail(u.id)).length).toBe(u.packageId ? 0 : 1);
  });

  it("从箱里发出来的包裹：整箱费用只分给进箱的那几件，它里面的件详情里也不列", async () => {
    const a = await order([[CUP, 3]], 2);
    await put(a, CUP, 2, 1);
    const [box] = await db.insert(consolidations).values({ forwarder: "DEMO 转运" }).returning();
    await db.insert(consolidationPackages).values([{ consolidationId: box!.id, packageId: a.boxes[0]!, role: "inbound" }, { consolidationId: box!.id, packageId: a.boxes[1]!, role: "outbound" }]);
    await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "consolidation", scopeId: box!.id, amount: "80", currency: "CNY", paidAt: new Date(Date.UTC(2026, 11, 3)) });
    for (const u of await unitsOf(a)) expect([Number(u.feesCny) > 0, (await detail(u.id)).length]).toEqual(u.packageId === a.boxes[0] ? [true, 1] : [false, 0]);
  });

  it("包裹里只剩卖掉以后被取消的那行商品：当作没有货，费用分给没选包裹的", async () => {
    const a = await order([[CUP, 2], [LAMP, 1]], 2);
    await put(a, LAMP, 0, 1);
    await fee(a.boxes[1]!);
    expect(await agree(a, a.boxes[1]!)).toEqual(["own", 280]);
    const lamp = (await unitsOf(a)).find((u) => u.packageId === a.boxes[1])!;
    await sell(lamp.id);
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.id, lamp.orderItemId));
    expect((await unitsOf(a)).find((u) => u.id === lamp.id)).toMatchObject({ surplus: true, packageId: a.boxes[1] });
    expect(await agree(a, a.boxes[1]!)).toEqual(["loose", 280]);
  });
});

describe("提示说的和算的一样", () => {
  /** 保温杯在甲包、乙包里各几件（一共 3 件），台灯在甲包；null = 没分过 */
  const shares = [null, [3, 0], [2, 1], [2, 0], [0, 3], [0, 1]] as const;
  for (const mine of ["in_transit", "delivered", "cancelled"]) for (const other of ["in_transit", "delivered", "cancelled"]) {
    it(`记着费用的${mine}，另一个${other}`, async () => {
      for (const share of shares) {
        const a = await order([[CUP, 3], [LAMP, 1]], 2);
        if (share) for (const [name, ...counts] of [[CUP, ...share], [LAMP, 1]] as const) await put(a, name, ...counts);
        await fee(a.boxes[1]!);
        for (const [k, s] of [other, mine].entries()) if (s !== "in_transit") await stage(a.boxes[k]!, s);
        const [says, cost] = await agree(a, a.boxes[1]!);
        const where = `甲乙 ${share ?? "没分过"}`;
        if (mine === "cancelled") expect([says, cost], where).toEqual(other === "cancelled" ? ["off", 0] : ["rest", 280]);
        else expect(cost, where).toBe(says === "none" ? 200 : 280);
        await client.exec("truncate orders, packages, cost_entries cascade");
      }
    });
  }
});

describe("几张单共用一个包裹（v3.18.7）", () => {
  it("货都在另一张单里：这一张说清楚费用分给了那边，不说「先按没选包裹的几件一起分」", async () => {
    const a = await order([[CUP, 2]], 1);
    const b = await order([[LAMP, 2]], 1, [a.boxes[0]!]);
    await fee(a.boxes[0]!);
    expect(await agree(a, a.boxes[0]!)).toEqual(["own", 280]);
    expect(await agree(b, a.boxes[0]!)).toEqual(["others", 200]);
    // 照提示去选：这一单的货放进去，两张单一起分
    await put(b, LAMP, 0, 2);
    expect(await agree(b, a.boxes[0]!)).toEqual(["own", 240]);
    expect(await agree(a, a.boxes[0]!)).toEqual(["own", 240]);
  });

  it("这一张整单取消了：费用算在另一张上，不说「没算进哪一件」", async () => {
    const a = await order([[CUP, 2]], 1);
    const b = await order([[LAMP, 2]], 0, [a.boxes[0]!]);
    await fee(a.boxes[0]!);
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.orderId, b.id));
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, b.id));
    expect(await agree(b, a.boxes[0]!)).toEqual(["offOthers", 0]);
    expect(await agree(a, a.boxes[0]!)).toEqual(["own", 280]);
  });

  it("那边只剩卖掉以后被取消的一件：不算那边有货；没和别人共用的包裹也不写有", async () => {
    const a = await order([[CUP, 2]], 2);
    const b = await order([[LAMP, 1]], 0, [a.boxes[1]!]);
    await put(a, CUP, 2, 0);
    await fee(a.boxes[1]!);
    expect(await agree(a, a.boxes[1]!)).toEqual(["others", 200]);
    expect(Object.fromEntries((await viewOf(a)).parcels.map((p) => [p.id, p.others]))).toEqual({ [a.boxes[0]!]: undefined, [a.boxes[1]!]: "in" });
    const lamp = (await unitsOf(b))[0]!;
    await sell(lamp.id);
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.id, lamp.orderItemId));
    expect(await unitsOf(b)).toMatchObject([{ surplus: true }]);
    expect(await agree(a, a.boxes[1]!)).toEqual(["none", 200]);
  });

  /** 两张单各 2 件，共用乙包；各自还有一个自己的包裹。数字是 [自己的包裹, 乙包] 里几件；null = 没分过 */
  const splits = [null, [2, 0], [1, 1], [1, 0], [0, 2]] as const;
  for (const shared of ["in_transit", "cancelled"]) for (const own of ["in_transit", "cancelled"]) {
    it(`共用的${shared}，这一张自己的${own}：两张的提示都和算的一样`, async () => {
      for (const mine of splits) for (const theirs of splits) {
        const a = await order([[CUP, 2]], 2);
        const [box] = [a.boxes[1]!];
        const b = await order([[LAMP, 2]], 1, [box]);
        if (mine) await put(a, CUP, ...mine);
        if (theirs) await put(b, LAMP, ...theirs);
        await fee(box);
        if (own === "cancelled") await stage(a.boxes[0]!, own);
        if (shared === "cancelled") await stage(box, shared);
        for (const o of [a, b]) await agree(o, box);
        await client.exec("truncate orders, packages, cost_entries cascade");
      }
    });
  }
});

describe("清单抽屉和运单详情说同一句话（v3.18.7）", () => {
  const cards = [["两个取消了一个", null, "cancelled"], ["分过，里面那个取消了", [1, 1], "cancelled"], ["两个都在途，没分过", null, "in_transit"], ["分了一部分", [1, 0], "in_transit"], ["都分好了", [1, 1], "in_transit"]] as const;
  it.each(cards)("%s：抽屉写的包裹，就是算成本时的包裹", async (_, share, last) => {
    const a = await order([[CUP, 2]], 2);
    if (share) await put(a, CUP, ...share);
    if (last === "cancelled") await stage(a.boxes[1]!, last);
    const units = await unitsOf(a);
    const view = await viewOf(a);
    const { where, left } = itemParcels(view).get(units[0]!.orderItemId)!;
    const live = view.parcels.filter((p) => p.stage !== "cancelled").map((p) => p.id);
    expect(where.filter((w) => live.includes(w.packageId)).map((w) => [w.packageId, w.quantity])).toEqual(live.map((id) => [id, units.filter((u) => u.packageId === id).length]).filter(([, n]) => n));
    expect(left, "还没选的件数").toBe(units.filter((u) => !u.packageId).length);
    expect(left).toBe(looseShares(view.items, view.parcels)[0]?.quantity ?? 0);
  });
});
