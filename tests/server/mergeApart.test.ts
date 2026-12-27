/**
 * v3.7.1 分开买的同名两行（各分到一个包裹）和合并、恢复合掉的单、取消、删包裹再恢复混着来：前后一样，记号也一样。
 * 单号、金额、商品全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq, inArray, sql } from "drizzle-orm";
import type { StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, deletedShipments, orderItemAllocations, orderItems, orderPackages, orders, packages, stockUnits } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { applyMailExtractUpdate } from "../../server/services/orders/writes.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const NO = "250-9330001-1000001";
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, `订单号 ${NO}`] as const;
const CUP = "DEMO 保温杯 480ml";
const [T1, T2, T3] = ["JD9330000001", "JD9330000002", "JD9330000003"] as const;
let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec("truncate orders, packages, cost_entries, deleted_shipments, audit_logs cascade");
  n = 0;
});

const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
/** rows：几件、分到第几个包裹（空着就不分） */
async function order(rows: readonly (readonly [quantity: number, box: number | null])[], ...boxes: [no: string, stage: string][]) {
  const orderNo = NOS[n]!;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "CNY", amount: "100", createdAt: new Date(Date.UTC(2026, 11, 1, n++)) }).returning();
  const items = await db.insert(orderItems).values(rows.map(([quantity], i) => ({ orderId: o!.id, name: CUP, quantity, raw: i ? null : { demo: 1 } }))).returning();
  const ids: string[] = [];
  for (const [trackingNo, stage] of boxes) {
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo, stage }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: p!.id, amount: "10", currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") });
    ids.push(p!.id);
  }
  const list = rows.flatMap(([quantity, box], i) => (box === null ? [] : [{ orderItemId: items[i]!.id, packageId: ids[box]!, quantity }]));
  if (list.length) await ok("PUT", `/api/orders/${o!.id}/allocations`, { allocations: list });
  await refreshOrderStatus(db, o!.id);
  return { id: o!.id, items: items.map((i) => i.id), boxes: ids };
}
const twins = (stage = "in_transit") => order([[1, 0], [1, 1]], [T1, stage], [T2, stage]);
const link = async (orderId: string, packageId: string) => {
  await db.insert(orderPackages).values({ orderId, packageId });
  await refreshOrderStatus(db, orderId);
};
const merge = (keepId: string, dropId: string, itemsFrom = keepId) => ok("POST", "/api/orders/merge", { keepId, dropIds: [dropId], itemsFrom });
const remove = (orderId: string, packageId: string | null) => ok("POST", "/api/shipments/delete", { items: [{ orderId, packageId }] });
/** 恢复这几条；不给就是全部 */
const restore = async (pick?: (t: { orderId: string; packageId: string | null }) => boolean) => {
  const list = (await db.select().from(deletedShipments)).filter((t) => !pick || pick(t));
  const r = await ok("POST", "/api/trash/restore", { ids: list.map((t) => t.id) });
  if (r.failed.length || !r.restored.length) throw new Error(`恢复失败 ${JSON.stringify(r)}`);
};
const cancelMail = (id: string) => applyMailExtractUpdate(db, id, { status: "已取消", items: [], actor: "mail_job" });
/** 记号：每行的 raw */
const marks = async (ids: readonly string[]) => new Map((await db.select().from(orderItems).where(inArray(orderItems.id, [...ids]))).map((i) => [i.id, i.raw]));
const apart = async (ids: readonly string[]) => [...(await marks(ids)).values()].map((r) => (r as { apart?: boolean } | null)?.apart ?? null);
const count = async (id: string) => {
  await ensureStock(db);
  return (await db.select({ u: stockUnits }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, id))).filter((x) => !x.u.surplus).length;
};
async function look() {
  await ensureStock(db);
  const page = (await ok("GET", "/api/stock?status=all&size=200")) as StockPage;
  return {
    单: (await db.select().from(orders).orderBy(asc(orders.id))).map((o) => [o.id, o.status]),
    行: (await db.select().from(orderItems).orderBy(asc(orderItems.id))).map((i) => [i.id, i.orderId, i.quantity, i.cancelled, i.raw]),
    分配: (await db.select().from(orderItemAllocations)).map((a) => `${a.orderItemId} ${a.packageId} ${a.quantity}`).sort(),
    件: (await db.select().from(stockUnits)).map((u) => [u.orderItemId, u.seq, u.packageId, u.place, u.itemCostCny, u.feesCny, u.surplus].join(" ")).sort(),
    占用: page.capital,
  };
}

describe("记号跟着包裹走", () => {
  it.each([0, 1])("删第 %i 个包裹记上，恢复了就去掉，别的留着", async (which) => {
    const o = await twins();
    const was = await look();
    await remove(o.id, o.boxes[which]!);
    expect([await apart(o.items), await count(o.id)]).toEqual([[true, true], 2]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it.each([0, 1])("两个都删了、单也跟着删：先恢复第 %i 个，还记着，是 2 件；都恢复了才去掉", async (first) => {
    const o = await twins();
    const was = await look();
    await remove(o.id, o.boxes[1 - first]!);
    await remove(o.id, o.boxes[first]!);
    await restore((t) => t.packageId === o.boxes[first]);
    expect([await apart(o.items), await count(o.id)]).toEqual([[true, true], 2]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it("两行装在两个一样的包裹里，不是分开买的：删一个记「不是」，恢复了去掉", async () => {
    const o = await order([[1, null], [1, null]], [T1, "in_transit"], [T2, "in_transit"]);
    await db.insert(orderItemAllocations).values(o.items.flatMap((orderItemId) => o.boxes.map((packageId) => ({ orderItemId, packageId, quantity: 1 }))));
    await db.delete(orderItemAllocations).where(eq(orderItemAllocations.orderItemId, o.items[1]!));
    await db.insert(orderItemAllocations).values({ orderItemId: o.items[1]!, packageId: o.boxes[1]!, quantity: 1 });
    const [was, had] = [await look(), await count(o.id)];
    for (const box of o.boxes) {
      await remove(o.id, box);
      expect(await count(o.id)).toBe(had);
      await restore();
      expect(await look()).toEqual(was);
    }
  });
});

describe("分开买的两行，和合并、取消混着来", () => {
  for (const keep of ["分开买的", "另一张"] as const) for (const from of ["分开买的", "另一张"] as const)
    it(`留${keep}、照${from}：合着时删包裹、恢复，再拆开，都一样`, async () => {
      const a = await twins("pending_ship");
      const b = await order([[1, 0]], [T3, "pending_ship"]);
      const was = await look();
      const [k, d] = keep === "分开买的" ? [a, b] : [b, a];
      await merge(k.id, d.id, (from === "分开买的" ? a : b).id);
      const had = await count(k.id);
      expect(had).toBe(from === "分开买的" ? 2 : 1);
      const merged = await look();
      for (const { packageId } of await db.select().from(orderPackages).where(eq(orderPackages.orderId, k.id))) {
        await remove(k.id, packageId);
        expect(await count(k.id)).toBe(had);
        await restore((t) => t.packageId === packageId);
        expect(await look()).toEqual(merged);
      }
      // 合着时删掉的包裹，和合掉的那张一起恢复
      await remove(k.id, a.boxes[0]!);
      await restore();
      expect(await look()).toEqual(was);
    });
  for (const who of ["人点", "来信"] as const) for (const keep of [0, 1])
    it(`删了一个包裹再合并，合着时${who}取消、恢复，都拆回去（留 ${keep}）：和删之前一样`, async () => {
      const list = [await twins("pending_ship"), await order([[1, 0]], [T3, "pending_ship"])];
      const was = await look();
      const [a, k, d] = [list[0]!, list[keep]!, list[1 - keep]!];
      await remove(a.id, a.boxes[1]!);
      await merge(k.id, d.id, a.id);
      expect(await count(k.id)).toBe(2);
      await (who === "人点" ? ok("POST", `/api/orders/${k.id}/cancel`, {}) : cancelMail(k.id));
      expect(await count(k.id)).toBe(0);
      await ok("POST", `/api/orders/${k.id}/cancel/undo`, {});
      expect(await count(k.id)).toBe(2);
      await restore();
      expect(await look()).toEqual(was);
    });
});

describe("包裹在最近删除里的时候，合并、拆开", () => {
  it("合进来的单占了位子，自己的包裹再恢复：自己的分配不少，拆开以后一样", async () => {
    const a = await order([[2, 0]], [T1, "pending_ship"], [T2, "pending_ship"]);
    const b = await order([[2, 0]], [T3, "pending_ship"]);
    const was = await look();
    await remove(a.id, a.boxes[0]!);
    await merge(a.id, b.id);
    const seats = async () => (await db.select().from(orderItemAllocations).where(eq(orderItemAllocations.orderItemId, a.items[0]!))).map((x) => [x.packageId, x.quantity]);
    expect(await seats()).toEqual([[b.boxes[0], 2]]);
    await restore((t) => t.packageId === a.boxes[0]);
    expect(await seats()).toEqual([[a.boxes[0], 2]]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it("合并时补到留的单上的分配，包裹删掉以后拆开：恢复包裹不再多出来", async () => {
    const a = await order([[2, null]], [T1, "pending_ship"], [T2, "pending_ship"]);
    const b = await order([[1, null]]);
    await link(b.id, a.boxes[0]!);
    // 里面还有第三张单的货，所以只是从 a 上拿走
    await link((await order([[1, null]])).id, a.boxes[0]!);
    await ok("PUT", `/api/orders/${b.id}/allocations`, { allocations: [{ orderItemId: b.items[0], packageId: a.boxes[0], quantity: 1 }] });
    const was = await look();
    await merge(a.id, b.id);
    await remove(a.id, a.boxes[0]!);
    await restore((t) => t.orderId === b.id);
    await restore();
    expect(await look()).toEqual(was);
  });
  it("件数照合掉的那张，合着时单独恢复留的单自己的包裹；再拆开：分配回到自己那一行", async () => {
    const [a, b, c] = [await twins("pending_ship"), await order([[2, 0]], [T3, "pending_ship"]), await order([[1, null]])];
    const was = await look();
    await remove(a.id, a.boxes[1]!);
    await merge(a.id, b.id, b.id);
    await merge(a.id, c.id, c.id);
    await restore((t) => t.packageId === a.boxes[1]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it("合掉的那张更早删掉的包裹，合着时单独恢复，中间又合过一张：分配回到自己那一行", async () => {
    const [a, b, c] = [await order([[1, null]]), await twins("pending_ship"), await order([[2, null]], [T3, "pending_ship"])];
    const was = await look();
    await remove(b.id, b.boxes[1]!);
    await merge(a.id, b.id);
    await merge(a.id, c.id, c.id);
    await restore((t) => t.packageId === b.boxes[1]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it.each(["留的先", "合掉的先", "一起"])("两张共用的包裹，合并前从留的那张上拿走了，恢复%s：两张都还挂着", async (first) => {
    const [a, b] = [await order([[1, 0], [1, 1]], [T1, "in_transit"], [T2, "pending_ship"]), await order([[2, 0]], [T3, "delivered"])];
    await link(b.id, a.boxes[1]!);
    const [was, links] = [await look(), async () => (await db.select().from(orderPackages)).map((l) => `${l.orderId} ${l.packageId}`).sort()];
    const had = await links();
    await remove(a.id, a.boxes[1]!);
    await merge(a.id, b.id, b.id);
    if (first !== "一起") await restore((t) => (first === "留的先" ? t.packageId === a.boxes[1] : t.orderId === b.id));
    await restore();
    expect([await look(), await links()]).toEqual([was, had]);
  });
  it("删掉的包裹和合进来的同号，件数照合进来的：合着时恢复、并成一个，拆开后不多出分配", async () => {
    const [a, b] = [await order([[3, 0]], [T1, "pending_ship"], [T2, "pending_ship"]), await order([[1, null], [1, null]], [T1, "at_warehouse"])];
    const was = await look();
    await remove(a.id, a.boxes[0]!);
    await merge(a.id, b.id, b.id);
    await restore((t) => t.packageId === a.boxes[0]);
    expect(await db.select().from(orderPackages)).toHaveLength(2);
    await restore();
    expect(await look()).toEqual(was);
  });
  it.each(["", "，之后又删掉过"])("别的单在最近删除里时，共用的包裹并进了同号的另一个；合着时恢复它%s，再拆开：它的包裹、分配也回到原来那个", async (more) => {
    const [a, b] = [await order([[2, null]], [T1, "pending_ship"]), await order([[1, null]], [T1, "pending_ship"])];
    const other = await order([[3, null]], [T3, "in_transit"]);
    await link(other.id, b.boxes[0]!);
    await ok("PUT", `/api/orders/${other.id}/allocations`, { allocations: [{ orderItemId: other.items[0], packageId: b.boxes[0], quantity: 3 }] });
    const [was, links] = [await look(), async () => (await db.select().from(orderPackages)).map((l) => `${l.orderId} ${l.packageId}`).sort()];
    const had = await links();
    for (const id of [b.boxes[0]!, other.boxes[0]!]) await remove(other.id, id);
    await merge(a.id, b.id);
    await restore((t) => t.orderId === other.id);
    if (more) for (const l of await db.select().from(orderPackages).where(eq(orderPackages.orderId, other.id))) await remove(other.id, l.packageId);
    await restore((t) => t.orderId === b.id);
    if (more) await restore();
    expect([await look(), await links()]).toEqual([was, had]);
  });
  it("先后合了两张，先恢复前一张：它的商品不会分得比买的多", async () => {
    const [keep, a, b] = [await order([[1, null]]), await order([[1, 0]], [T1, "pending_ship"]), await order([[1, 0]], [T3, "pending_ship"])];
    await link(b.id, a.boxes[0]!);
    const was = await look();
    await merge(keep.id, a.id, a.id);
    await merge(keep.id, b.id);
    await restore((t) => t.orderId === a.id);
    expect(await db.select().from(orderItemAllocations).where(eq(orderItemAllocations.orderItemId, a.items[0]!))).toMatchObject([{ packageId: a.boxes[0], quantity: 1 }]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it("两张共用的包裹先从合掉的那张上拿走，件数照它的，合着时又从留的单上删掉；恢复以后两张的分配都在", async () => {
    const [a, b] = [await order([[1, 0]], [T1, "at_warehouse"]), await order([[1, null]], [T3, "pending_ship"])];
    await link(b.id, a.boxes[0]!);
    await ok("PUT", `/api/orders/${b.id}/allocations`, { allocations: [{ orderItemId: b.items[0], packageId: a.boxes[0], quantity: 1 }] });
    const was = await look();
    await remove(b.id, a.boxes[0]!);
    await merge(a.id, b.id, b.id);
    await remove(a.id, a.boxes[0]!);
    await restore();
    expect(await look()).toEqual(was);
  });
  it.each([["合掉的", "一起"], ["合掉的", "从后往前"], ["留的", "一起"], ["留的", "从后往前"]])("%s那张先删掉一个包裹，再合进来一张同号的、又合一张照它件数的；单独恢复那个包裹（并成一个），再%s恢复：都恢复得了，和原来一样", async (whose, turn) => {
    const [keep, a, b, c] = [await order([[1, null]], [T3, "at_warehouse"]), await order([[1, 0]], [T1, "pending_ship"], [T2, "in_transit"]), await order([[2, null]]), await order([[1, null]], [T1, "pending_ship"])];
    const main = whose === "留的" ? a : keep;
    const was = await look();
    await remove(a.id, a.boxes[0]!);
    if (main !== a) await merge(keep.id, a.id);
    await merge(main.id, c.id);
    await merge(main.id, b.id, b.id);
    await restore((t) => t.packageId === a.boxes[0]);
    expect((await db.select().from(packages).where(eq(packages.trackingNo, T1)))).toHaveLength(1);
    if (turn !== "一起") for (const o of [b, c, ...(main === a ? [] : [a])]) await restore((t) => t.orderId === o.id);
    else await restore();
    expect(await db.select().from(deletedShipments)).toEqual([]);
    expect(await look()).toEqual(was);
  });
  it("三张合一张，先恢复没有包裹的那张：它的商品不带走别的单的包裹", async () => {
    const [keep, a, b] = [await order([[1, null]]), await order([[1, null]]), await order([[1, 0]], [T3, "pending_ship"])];
    const was = await look();
    await ok("POST", "/api/orders/merge", { keepId: keep.id, dropIds: [a.id, b.id], itemsFrom: a.id });
    expect(await db.select().from(orderItemAllocations)).toMatchObject([{ orderItemId: a.items[0], packageId: b.boxes[0] }]);
    await restore((t) => t.orderId === a.id);
    expect(await db.select().from(orderItemAllocations)).toEqual([]);
    await restore();
    expect(await look()).toEqual(was);
  });
  it.each([["重算过", true], ["没重算过", false]] as const)("删掉已签收的包裹，这中间%s状态：恢复包裹以后状态和原来一样", async (_, again) => {
    const a = await order([[2, 0], [2, 1]], [T1, "delivered"], [T2, "at_warehouse"]);
    const status = async () => (await db.select({ s: orders.status }).from(orders).where(eq(orders.id, a.id)))[0]!.s;
    expect(await status()).toBe("部分签收");
    await remove(a.id, a.boxes[0]!);
    if (again) expect(await refreshOrderStatus(db, a.id)).toBe("待集运");
    await restore();
    expect(await status()).toBe("部分签收");
  });
  it.each([["留的", "单先"], ["留的", "包裹先"], ["留的", "一起"], ["合掉的", "包裹先"], ["合掉的", "一起"]])("同名、单价不同的两行只有一行分了包裹（在%s那张上），另一行合并时才有；删掉那个包裹再恢复（%s）：不多出「分开买」", async (whose, first) => {
    const [two, one] = [await order([[1, null], [1, null]], [T1, "pending_ship"]), await order([[1, null], [1, null]], [T2, "pending_ship"], [T3, "pending_ship"])];
    // 合并时一样的几行按编号先后对：前一行对前一行
    for (const o of [two, one]) {
      o.items.sort();
      for (const [i, unitPrice] of ["30", "40"].entries()) await db.update(orderItems).set({ unitPrice }).where(eq(orderItems.id, o.items[i]!));
    }
    await ok("PUT", `/api/orders/${two.id}/allocations`, { allocations: [{ orderItemId: two.items[1], packageId: two.boxes[0], quantity: 1 }] });
    await ok("PUT", `/api/orders/${one.id}/allocations`, { allocations: one.items.map((orderItemId, i) => ({ orderItemId, packageId: one.boxes[i], quantity: 1 })) });
    const was = await look();
    const [keep, drop] = whose === "留的" ? [two, one] : [one, two];
    await merge(keep.id, drop.id, two.id);
    const added = (await db.select().from(orderItemAllocations)).filter((a) => a.packageId !== two.boxes[0]);
    expect(added).toHaveLength(1);
    await remove(keep.id, added[0]!.packageId);
    expect(await apart(two.items)).toEqual([true, true]);
    if (first !== "一起") await restore((t) => (first === "单先") === (t.orderId === drop.id));
    await restore();
    expect(await look()).toEqual(was);
  });
  const resaved = [
    ["件数照合掉的，改分到它自己的另一个包裹：照人分的", "合掉的", 1, [[1, 2]]],
    ["件数照合掉的，改分到留的那张的包裹：那一份去掉", "合掉的", 2, []],
    ["件数照留的，改分到合掉的那张的包裹：那一份去掉", "留的", 0, [[0, 2]]],
  ] as const;
  it.each((["商品分配", "包裹和商品"] as const).flatMap((where) => resaved.map((r) => [where, ...r] as const)))("合着时在「%s」里重新分过，再拆开。%s", async (where, _, from, box, drops) => {
    const [a, b] = [await order([[2, 0]], [T2, "pending_ship"]), await order([[2, 0]], [T1, "pending_ship"], [T3, "pending_ship"])];
    await merge(a.id, b.id, from === "留的" ? a.id : b.id);
    const [item] = await db.select().from(orderItems);
    const to = [...b.boxes, ...a.boxes][box];
    if (where === "商品分配") await ok("PUT", `/api/orders/${a.id}/allocations`, { allocations: [{ orderItemId: item!.id, packageId: to, quantity: 2 }] });
    else await ok("PUT", `/api/orders/${a.id}/parcels`, { parcels: [...b.boxes, ...a.boxes].map((id) => ({ id, items: id === to ? [{ itemId: item!.id, quantity: 2 }] : [] })) });
    await restore();
    const of = async (id: string) => (await db.select().from(orderItemAllocations).where(eq(orderItemAllocations.orderItemId, id))).map((x) => [x.packageId, x.quantity]);
    expect(await of(b.items[0]!)).toEqual(drops.map(([i, n]) => [b.boxes[i], n]));
    expect(await of(a.items[0]!)).toEqual(from === "留的" ? [] : [[a.boxes[0], 2]]);
  });
  it("别的单和合并过的单共用一个包裹：它自己的包裹恢复回来，状态跟着算", async () => {
    const a = await order([[1, null]], [T1, "pending_ship"]);
    const b = await order([[1, null]], [T1, "at_warehouse"]);
    const c = await order([[1, null]], [T2, "in_transit"]);
    await link(c.id, a.boxes[0]!);
    const was = await look();
    await merge(a.id, b.id);
    await remove(c.id, c.boxes[0]!);
    await restore((t) => t.orderId === b.id);
    await restore();
    expect(await look()).toEqual(was);
  });
});

it("一次导入的几单，建单时间一样：删掉再恢复，一箱里的零头不换人", async () => {
  const list = await db.insert(orders).values([0, 1].map((i) => ({ platform: "Amazon.co.jp", orderNo: NOS[i], currency: "CNY", amount: "100", status: "运输中", createdAt: sql`'2026-12-01T00:00:00.123456Z'::timestamptz` }))).returning();
  await db.insert(orderItems).values(list.map((o) => ({ orderId: o.id, name: CUP, quantity: 1 })));
  const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: T1, stage: "in_transit" }).returning();
  await db.insert(orderPackages).values(list.map((o) => ({ orderId: o.id, packageId: p!.id })));
  await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: p!.id, amount: "0.01", currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") });
  const was = await look();
  // 编号大的先删：排在后面的才看得出有没有挪到前面
  for (const o of list.sort((a, b) => (a.id < b.id ? 1 : -1))) {
    await remove(o.id, p!.id);
    await restore();
    expect(await look()).toEqual(was);
  }
});
