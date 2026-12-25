/** 恢复要连包裹一起回来、按点取消之前的样子回去；旧版本里发了货还停在已取消的，启动时补算。单号、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import type { StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orderPackages, orders, packageLegs, packages } from "../../server/db/schema.ts";
import { applyMailExtractUpdate, cancelOrder, correctPackageStage, createOrder, linkPackage, refreshOrderStatus, undoCancel } from "../../server/services/orders.ts";
import { healShippedCancelled } from "../../server/services/orders/cancelHeal.ts";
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

const [CUP, LAMP, BOX] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"] as const;
const make = async (names: readonly string[], stages: string[] = []) => {
  const k = ++n;
  const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: `250-96100${String(k).padStart(2, "0")}-1000001`, items: names.map((name) => ({ name, quantity: 1 })), actor: "user" });
  const id = r.order!.id;
  for (const [i, stage] of stages.entries()) await linkPackage(db, id, { carrier: "京东物流", trackingNo: `JD96100${k}000${i}`, stage, linkSource: "manual" });
  return id;
};
const mail = (id: string, status: string, names: readonly string[] = [], track?: string) =>
  applyMailExtractUpdate(db, id, { status, latestSummary: status, items: names.map((name) => ({ name, quantity: 1 })), ...(track ? { package: { carrier: "京东物流", trackingNo: track } } : {}), actor: "mail_job", matchReason: "same_order_no" });
const row = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
const boxes = async (id: string) => (await db.select({ no: packages.trackingNo, stage: packages.stage }).from(packages).innerJoin(orderPackages, eq(orderPackages.packageId, packages.id)).where(eq(orderPackages.orderId, id))).sort((a, b) => a.no!.localeCompare(b.no!)).map((p) => p.stage);
const off = async (id: string) => (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).filter((i) => i.cancelled).map((i) => i.name).sort();
const units = async (id: string) => ((await call(db, "GET", "/api/stock?size=100")).json as StockPage).units.filter((u) => u.orderId === id).length;
const look = async (id: string) => ({ 状态: (await row(id)).status, 取消: await off(id), 包裹: await boxes(id), 件: await units(id) });
/** v3.7.0 和更早的取消记录，没写取消了哪几行、包裹原来到哪一步 */
const oldLog = async (id: string) => {
  for (const a of await db.select().from(auditLogs).where(and(eq(auditLogs.objectId, id), eq(auditLogs.action, "order.cancel")))) await db.update(auditLogs).set({ diff: { status: "已取消", packagesCancelled: 1 } }).where(eq(auditLogs.id, a.id));
};
/** 旧版本里来了发货信：包裹挂上了，单没有重新算 */
const shippedUnderOld = async (id: string, stage = "in_transit") => {
  const [p] = await db.insert(packages).values({ carrier: "京东物流", trackingNo: `JD9620000${++n}`, stage }).returning();
  await db.insert(orderPackages).values({ orderId: id, packageId: p!.id, linkSource: "auto" });
  return p!.id;
};

describe("人点取消：包裹里还装着别的单", () => {
  const share = async (a: string, b: string) => {
    const [p] = await db.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, a));
    await db.insert(orderPackages).values({ orderId: b, packageId: p!.id, linkSource: "manual" });
  };

  it.each([["有商品明细的", [CUP]], ["没有商品明细的", []]])("%s：只取消这一单，那个包裹和那一单照旧；恢复后和原来一样", async (_l, names) => {
    const [a, b] = [await make(names, ["in_transit", "pending_ship"]), await make([LAMP])];
    await share(a, b);
    const [shared] = await db.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, b));
    const [no] = await db.select({ stage: packages.stage }).from(packages).where(eq(packages.id, shared!.id));
    await applyMailExtractUpdate(db, b, { status: "待发货", items: [], actor: "user" });
    const before = [await look(a), await look(b)];
    await cancelOrder(db, a, { actor: "user" });
    const now = await look(a);
    expect({ ...now, 包裹: [...now.包裹].sort() }).toEqual({ 状态: "已取消", 取消: [...names], 包裹: ["cancelled", no!.stage].sort(), 件: 0 });
    expect(await look(b)).toEqual(before[1]);
    // 包裹后来又有新动态，也不把这一单带回来
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, shared!.id));
    for (const id of [a, b]) await refreshOrderStatus(db, id);
    expect([(await row(a)).status, (await row(b)).status]).toEqual(["已取消", "已签收"]);
    await db.update(packages).set({ stage: no!.stage }).where(eq(packages.id, shared!.id));
    await refreshOrderStatus(db, b);
    await undoCancel(db, a);
    expect([await look(a), await look(b)]).toEqual(before);
  });

  it("两张都取消了，包裹才跟着取消；先恢复后取消的那张，包裹回到原来那一步", async () => {
    const [a, b] = [await make([CUP], ["in_transit"]), await make([LAMP])];
    await share(a, b);
    await cancelOrder(db, a, { actor: "user" });
    expect(await boxes(b)).toEqual(["in_transit"]);
    await cancelOrder(db, b, { actor: "user" });
    expect([await look(a), await look(b)].map((x) => [x.状态, x.包裹])).toEqual([["已取消", ["cancelled"]], ["已取消", ["cancelled"]]]);
    await undoCancel(db, b);
    expect([(await row(a)).status, (await row(b)).status, await boxes(b)]).toEqual(["已取消", "运输中", ["in_transit"]]);
    await undoCancel(db, a);
    expect([(await row(a)).status, (await row(b)).status, await boxes(a)]).toEqual(["运输中", "运输中", ["in_transit"]]);
  });
});

describe("人点恢复：商品和包裹一起回来", () => {
  it.each([["新版取消的", false], ["旧版本取消的", true]])("%s：没发出、在路上、已签收，都回到原来那一步", async (_l, old) => {
    for (const [stage, status] of [["pending_ship", "待发货"], ["in_transit", "运输中"], ["delivered", "已签收"]] as const) {
      const id = await make([CUP], [stage]);
      const before = await look(id);
      await cancelOrder(db, id, { actor: "user" });
      if (old) await oldLog(id);
      expect(await look(id)).toEqual({ 状态: "已取消", 取消: [CUP], 包裹: ["cancelled"], 件: 0 });
      expect(await undoCancel(db, id)).toMatchObject({ ok: true, status: before.状态 });
      expect(await look(id)).toEqual(before);
      if (stage !== "delivered") expect(before.状态).toBe(status);
    }
  });

  it("旧版本取消的，包裹连分段都没有：回到待发货", async () => {
    const id = await make([CUP], ["in_transit"]);
    await cancelOrder(db, id, { actor: "user" });
    await oldLog(id);
    await db.delete(packageLegs);
    await undoCancel(db, id);
    expect(await look(id)).toEqual({ 状态: "待发货", 取消: [], 包裹: ["pending_ship"], 件: 1 });
  });

  it.each([["新版取消的", false], ["旧版本取消的", true]])("%s：点取消之前就单独取消了的包裹，不跟着回来", async (_l, old) => {
    const id = await make([CUP, LAMP], ["in_transit", "in_transit"]);
    const [first] = await db.select().from(packages).where(eq(packages.trackingNo, `JD96100${n}0000`));
    expect(await correctPackageStage(db, first!.id, { toStage: "cancelled", reason: "DEMO" })).toMatchObject({ ok: true });
    const before = await look(id);
    expect(before.包裹).toEqual(["cancelled", "in_transit"]);
    await cancelOrder(db, id, { actor: "user" });
    if (old) await oldLog(id);
    await undoCancel(db, id);
    expect(await look(id)).toEqual(before);
  });

  it("只有这一个包裹、是单独取消的：点恢复就回到待发货，不停在已取消", async () => {
    const id = await make([CUP], ["in_transit"]);
    const [p] = await db.select().from(packages);
    await correctPackageStage(db, p!.id, { toStage: "cancelled", reason: "DEMO" });
    await cancelOrder(db, id, { actor: "user" });
    expect(await undoCancel(db, id)).toMatchObject({ ok: true, status: "待发货" });
    expect(await look(id)).toEqual({ 状态: "待发货", 取消: [], 包裹: ["pending_ship"], 件: 1 });
  });
});

describe("信先取消了一样，人又取消整单", () => {
  it.each([["新版取消的", false], ["旧版本取消的", true]])("%s：整单恢复，回到点取消之前；信取消的那样还是取消，以后发货了照样带回来", async (_l, old) => {
    const id = await make([CUP, LAMP, BOX]);
    await mail(id, "已取消", [LAMP]);
    const before = await look(id);
    expect(before).toEqual({ 状态: "待发货", 取消: [LAMP], 包裹: [], 件: 2 });
    await cancelOrder(db, id, { actor: "user" });
    if (old) await oldLog(id);
    expect((await look(id)).件).toBe(0);
    await undoCancel(db, id);
    expect(await look(id)).toEqual(before);
    await mail(id, "运输中", [LAMP], "JD9630000001");
    expect(await off(id)).toEqual([]);
  });

  it("只恢复其中一样：别的都还是取消；再点整单恢复，信取消的那样仍不回来", async () => {
    const id = await make([CUP, LAMP, BOX]);
    await mail(id, "已取消", [LAMP]);
    await cancelOrder(db, id, { actor: "user" });
    const [cup] = await db.select().from(orderItems).where(eq(orderItems.name, CUP));
    await undoCancel(db, id, [cup!.id]);
    expect(await off(id)).toEqual([BOX, LAMP].sort());
    await undoCancel(db, id);
    expect(await off(id)).toEqual([LAMP]);
  });

  it("信已经整单取消了，人又点了取消：恢复就全回来", async () => {
    const id = await make([CUP, LAMP], ["pending_ship"]);
    const before = await look(id);
    await mail(id, "已取消");
    await cancelOrder(db, id, { actor: "user" });
    await undoCancel(db, id);
    expect(await look(id)).toEqual(before);
  });

  it("那样单独点恢复：回来", async () => {
    const id = await make([CUP, LAMP]);
    await mail(id, "已取消", [LAMP]);
    await cancelOrder(db, id, { actor: "user" });
    await undoCancel(db, id);
    const [lamp] = await db.select().from(orderItems).where(eq(orderItems.name, LAMP));
    expect(await undoCancel(db, id, [lamp!.id])).toMatchObject({ ok: true });
    expect(await off(id)).toEqual([]);
  });
});

describe("已取消的单再来确认信", () => {
  it.each([["信取消的", "mail"], ["人取消的", "user"]])("%s：最新动态不变成待发货", async (_l, by) => {
    const id = await make([CUP]);
    await mail(id, "待发货", [CUP]);
    if (by === "mail") await mail(id, "已取消");
    else await cancelOrder(db, id, { actor: "user" });
    await mail(id, "待发货", [CUP]);
    expect(await row(id)).toMatchObject({ status: "已取消", latestSummary: "已取消" });
  });

  it("人取消的单来了发货信：最新动态照写运输中，状态不变", async () => {
    const id = await make([CUP]);
    await cancelOrder(db, id, { actor: "user" });
    await mail(id, "运输中", [CUP], "JD9640000001");
    expect(await row(id)).toMatchObject({ status: "已取消", latestSummary: "运输中" });
  });
});

describe("恢复以后，最新动态和现在的样子对得上", () => {
  const latest = async (id: string) => (await row(id)).latestSummary;
  const undo = async (id: string, ...names: string[]) => {
    const ids = (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).filter((i) => names.includes(i.name)).map((i) => i.id);
    expect(await undoCancel(db, id, names.length ? ids : undefined)).toMatchObject({ ok: true });
  };

  it.each([["还没发出", [], "待发货"], ["另一样在路上", ["in_transit"], "运输中"]] as const)("只取消了一样，恢复它（%s）：写现在的状态", async (_l, stages, status) => {
    const id = await make([CUP, LAMP], [...stages]);
    await mail(id, "已取消", [LAMP]);
    expect(await latest(id)).toBe(`「${LAMP}」已取消`);
    await undo(id, LAMP);
    expect(await row(id)).toMatchObject({ status, latestSummary: status });
  });

  it("取消了两样，一样一样恢复：只写还取消着的那样，都恢复了写状态", async () => {
    const id = await make([CUP, LAMP, BOX]);
    await mail(id, "已取消", [LAMP, BOX]);
    expect(await latest(id)).toBe(`「${LAMP}」「${BOX}」已取消`);
    await undo(id, LAMP);
    expect(await latest(id)).toBe(`「${BOX}」已取消`);
    await undo(id, BOX);
    expect(await latest(id)).toBe("待发货");
  });

  it("整单取消，只恢复一样：写还取消着的是哪样；全恢复了写状态", async () => {
    const id = await make([CUP, LAMP]);
    await mail(id, "已取消");
    expect(await latest(id)).toBe("已取消");
    await undo(id, CUP);
    expect(await latest(id)).toBe(`「${LAMP}」已取消`);
    await undo(id, LAMP);
    expect(await latest(id)).toBe("待发货");
  });

  it("信先取消一样、人又取消整单，整单恢复：还写着那样已取消", async () => {
    const id = await make([CUP, LAMP]);
    await mail(id, "已取消", [LAMP]);
    await cancelOrder(db, id, { actor: "user" });
    await undo(id);
    expect(await latest(id)).toBe(`「${LAMP}」已取消`);
  });

  it.each([["取消一样", [LAMP]], ["整单取消", []]] as const)("人锁了这一栏（%s）：不动", async (_l, names) => {
    const id = await make([CUP, LAMP]);
    await mail(id, "已取消", names);
    const was = await latest(id);
    await db.update(orders).set({ fieldLocks: { latestSummary: { locked: true, lockedAt: "", lockedBy: "user" } } }).where(eq(orders.id, id));
    await undo(id, LAMP);
    expect(await latest(id)).toBe(was);
  });

  it("写的是别的事：不动", async () => {
    const id = await make([CUP, LAMP, "DEMO 茶壶 白色"]);
    await mail(id, "已取消", [LAMP]);
    await mail(id, "已取消", [BOX]);
    const was = await latest(id);
    expect(was).toContain("没有动");
    await undo(id, LAMP);
    expect(await latest(id)).toBe(was);
  });
});

describe("启动时补算：信取消过，单上却有在路上、已签收的包裹", () => {
  it.each([["in_transit", "运输中"], ["delivered", "已签收"]])("包裹 %s：恢复并算进库存；第二次什么都不改", async (stage, status) => {
    const id = await make([CUP]);
    await mail(id, "已取消");
    await shippedUnderOld(id, stage);
    expect(await look(id)).toEqual({ 状态: "已取消", 取消: [CUP], 包裹: [stage], 件: 0 });
    expect(await healShippedCancelled(db)).toBe(1);
    expect(await look(id)).toEqual({ 状态: status, 取消: [], 包裹: [stage], 件: 1 });
    expect((await row(id)).latestSummary).toBe(status);
    const [after, logs] = [await row(id), (await db.select().from(auditLogs)).length];
    expect(await healShippedCancelled(db)).toBe(0);
    expect([await row(id), (await db.select().from(auditLogs)).length]).toEqual([after, logs]);
  });

  it("不该动的一行都不写：人取消的、包裹没发出的、包裹是和别的单共用的", async () => {
    const user = await make([CUP]);
    await cancelOrder(db, user, { actor: "user" });
    await shippedUnderOld(user);
    const both = await make([CUP]);
    await mail(both, "已取消");
    await cancelOrder(db, both, { actor: "user" });
    await shippedUnderOld(both);
    const waiting = await make([CUP]);
    await mail(waiting, "已取消");
    await shippedUnderOld(waiting, "pending_ship");
    const [a, b] = [await make([CUP], ["pending_ship"]), await make([LAMP])];
    const [p] = await db.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, a));
    await db.insert(orderPackages).values({ orderId: b, packageId: p!.id, linkSource: "manual" });
    await mail(a, "已取消");
    await db.update(packages).set({ stage: "in_transit" }).where(eq(packages.id, p!.id));
    const [before, logs] = [await db.select().from(orders).orderBy(orders.id), (await db.select().from(auditLogs)).length];
    expect(await healShippedCancelled(db)).toBe(0);
    expect([await db.select().from(orders).orderBy(orders.id), (await db.select().from(auditLogs)).length]).toEqual([before, logs]);
  });

  it("一张出错，别的照样补；不往外抛", async () => {
    const ids = [await make([CUP]), await make([LAMP])];
    for (const id of ids) { await mail(id, "已取消"); await shippedUnderOld(id); }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let first = true;
    expect(await healShippedCancelled(db, () => { if (first) { first = false; throw new Error("DEMO"); } })).toBe(1);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect(await healShippedCancelled(db)).toBe(1);
    expect(await Promise.all(ids.map(async (id) => (await row(id)).status))).toEqual(["运输中", "运输中"]);
  });
});
