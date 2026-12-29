/**
 * v3.13.0 件在包裹之间挪来挪去，到手日期不丢，也不带错（server/services/stock/arrivals.ts）；拿不动、留在原处的，存完说一声。单号、商品、日期全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, asc, eq, isNull } from "drizzle-orm";
import { stayedText, type ParcelsIn, type ParcelsView } from "../../shared/domain/parcels.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, orderItemAllocations, orderItems, orderPackages, orders, packageForwarding, packages, salesChannels, stockUnits } from "../../server/db/schema.ts";
import { appendPackageEvent, undoCompletePackage } from "../../server/services/orders.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { dropOtherArrival } from "../../server/services/lastTrack.ts";
import { setPackageTracking } from "../../server/services/packageLegs.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { trySave } from "../../src/lib/parcelsApi.ts";
import { bodyOf, formOf, moveAll, stayingText, type ParcelsForm } from "../../src/lib/parcelsForm.ts";
import { call } from "./googleFake.ts";

// 存完会在后台查一次物流：换成查不到的
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: async () => ({ ok: false, provider: "fake", events: [] }) }));

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(() => client.exec("truncate orders, packages, events, cost_entries, deleted_shipments, audit_logs, consolidations, sales cascade"));

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 3));
const D5 = "2026-12-05";
const today = () => new Date().toISOString().slice(0, 10);
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
type Order = { id: string; items: string[]; boxes: string[] };
/** 一单：每样几件，几个包裹（阶段）；put 是第几样放在第几个包裹、几件 */
async function order(counts: number[], stages: string[], put: [item: number, box: number, quantity: number][]): Promise<Order> {
  n += 1;
  const orderNo = `250-${9_700_000 + n}-1000001`;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}`, currency: "CNY", amount: "400", status: "运输中" }).returning();
  const items: string[] = [];
  for (const [i, quantity] of counts.entries()) items.push((await db.insert(orderItems).values({ orderId: o!.id, name: `DEMO ${"ABC"[i]}`, quantity, unitPrice: "100" }).returning())[0]!.id);
  const boxes: string[] = [];
  for (const [i, stage] of stages.entries()) {
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: `JDARR${n}X${i + 1}`, stage }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id, createdAt: new Date(Date.UTC(2026, 11, 2, 0, i)) });
    boxes.push(p!.id);
  }
  if (put.length) await db.insert(orderItemAllocations).values(put.map(([l, b, quantity]) => ({ orderItemId: items[l]!, packageId: boxes[b]!, quantity })));
  await refreshOrderStatus(db, o!.id);
  await ensureStock(db);
  return { id: o!.id, items, boxes };
}
/** 当作那天到手的：以前对账时记下的 */
const gotOn = async (o: Order, item: number, day: number) => void (await db.update(stockUnits).set({ receivedAt: at(day) }).where(eq(stockUnits.orderItemId, o.items[item]!)));
/** 人点「标完成」 */
const complete = async (box: string, day: number) => {
  await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, box));
  await appendPackageEvent(db, box, { occurredAt: at(day).toISOString(), summary: "手动标记已签收", eventType: "user_complete", isUserConfirmed: true });
};
const track = (box: string, day: number, summary: string) => appendPackageEvent(db, box, { occurredAt: at(day).toISOString(), summary, eventType: "track_poll" });
const view = async (o: Order) => (await ok("GET", `/api/orders/${o.id}/parcels`)).view as ParcelsView;
const bodyIn = (o: Order, boxes: [item: number, quantity: number][][]) => ({ parcels: o.boxes.map((id, i) => ({ id, items: (boxes[i] ?? []).map(([l, quantity]) => ({ itemId: o.items[l]!, quantity })) })) });
/** 「包裹和商品」里改成这样再存：每个包裹里第几样几件；没列到的就是还没定 */
async function put(o: Order, boxes: [item: number, quantity: number][][], more: Partial<ParcelsIn> = {}) {
  const v = await view(o);
  return ok("PUT", `/api/orders/${o.id}/parcels`, { expectedVersion: v.rowVersion, ...bodyIn(o, boxes), ...more });
}
/** 每件：哪样、在第几个包裹（0 = 没选）、哪天到手 */
const units = async (o: Order) => {
  await ensureStock(db);
  expect(await reconcileStock(db), "再对一次账不该有变化").toBe(false);
  const rows = await db.select({ u: stockUnits, name: orderItems.name }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.name), asc(stockUnits.seq));
  return rows.map(({ u, name }) => `${name.slice(-1)} 包裹${o.boxes.indexOf(u.packageId ?? "") + 1} ${u.receivedAt?.toISOString().slice(0, 10) ?? "没到手"}`);
};

describe("挪走又挪回来", () => {
  it.each([["挪到在路上的包裹", 1], ["改成还没定", null]] as const)("没有轨迹的包裹，%s再挪回来：还是原来那天", async (_, to) => {
    const o = await order([1, 1], ["delivered", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await gotOn(o, 0, 5);
    await put(o, to === null ? [[], [[1, 1]]] : [[], [[0, 1], [1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹${to === null ? 0 : 2} 没到手`, "B 包裹2 没到手"]);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, "B 包裹2 没到手"]);
  });

  it("先改成还没定，又放到别的包裹，再挪回来：还是原来那天", async () => {
    const o = await order([2, 1], ["delivered", "in_transit"], [[0, 0, 2], [1, 1, 1]]);
    await gotOn(o, 0, 5);
    await put(o, [[], [[1, 1]]]);
    await put(o, [[], [[0, 2], [1, 1]]]);
    expect(await units(o)).toEqual(["A 包裹2 没到手", "A 包裹2 没到手", "B 包裹2 没到手"]);
    await put(o, [[[0, 1]], [[0, 1], [1, 1]]]);
    await put(o, [[[0, 2]], [[1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, `A 包裹1 ${D5}`, "B 包裹2 没到手"]);
  });

  it("用旧的「商品分配」挪，也一样", async () => {
    const o = await order([1, 1], ["delivered", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await gotOn(o, 0, 5);
    const allocate = (box: number | null) => ok("PUT", `/api/orders/${o.id}/allocations`, { allocations: [...(box === null ? [] : [{ orderItemId: o.items[0], packageId: o.boxes[box], quantity: 1 }]), { orderItemId: o.items[1], packageId: o.boxes[1], quantity: 1 }] });
    for (const away of [1, null]) {
      await allocate(away);
      expect((await units(o))[0]).toBe(`A 包裹${away === null ? 0 : 2} 没到手`);
      await allocate(0);
      expect((await units(o))[0]).toBe(`A 包裹1 ${D5}`);
    }
  });

  it("签收以后又记过别的（关联了一封信、补了一条轨迹）：不跟着变", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await complete(o.boxes[0]!, 5);
    expect((await units(o))[0]).toBe(`A 包裹1 ${D5}`);
    await appendPackageEvent(db, o.boxes[0]!, { occurredAt: at(20).toISOString(), summary: "关联了一封信", eventType: "review_link" });
    await put(o, [[], [[0, 1], [1, 1]]]);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect((await units(o))[0]).toBe(`A 包裹1 ${D5}`);
  });

  it("记下来的那条给人看得懂，不露编号", async () => {
    const o = await order([2], ["delivered", "in_transit"], [[0, 0, 2]]);
    await gotOn(o, 0, 5);
    await put(o, [[[0, 1]], [[0, 1]]]);
    await ensureStock(db);
    const [log, ...more] = await db.select().from(auditLogs).where(eq(auditLogs.action, "stock.left_parcel"));
    expect(more).toEqual([]);
    expect(log).toMatchObject({ actor: "system", objectType: "package", objectId: o.boxes[0] });
    expect(log!.summary).toBe("有 1 件从签收了的包裹里挪走，到手日期先记着：2026-12-05");
  });
});

describe("挪到另一个已签收的包裹", () => {
  it("用那个包裹的日期，不带着旧的过去；挪回来又是原来的", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await complete(o.boxes[0]!, 5);
    await complete(o.boxes[1]!, 10);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, "B 包裹2 2026-12-10"]);
    await put(o, [[], [[0, 1], [1, 1]]]);
    expect(await units(o)).toEqual(["A 包裹2 2026-12-10", "B 包裹2 2026-12-10"]);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, "B 包裹2 2026-12-10"]);
  });

  it("两个包裹都没有记录，里面的两样对调：各用那个包裹原来的日期", async () => {
    const o = await order([1, 1], ["delivered", "delivered"], [[0, 0, 1], [1, 1, 1]]);
    await gotOn(o, 0, 5);
    await gotOn(o, 1, 10);
    await put(o, [[[1, 1]], [[0, 1]]]);
    expect(await units(o)).toEqual(["A 包裹2 2026-12-10", `B 包裹1 ${D5}`]);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, "B 包裹2 2026-12-10"]);
  });

  it("那个包裹什么记录都没有：不带旧日期，照它最后一次变动的时间", async () => {
    const o = await order([1], ["delivered", "delivered"], [[0, 0, 1]]);
    await gotOn(o, 0, 5);
    await db.update(packages).set({ updatedAt: at(12) }).where(eq(packages.id, o.boxes[1]!));
    await put(o, [[], [[0, 1]]]);
    expect(await units(o)).toEqual(["A 包裹2 2026-12-12"]);
  });

  it("以前没分过、两个包裹都到了的，分好以后各用自己那个包裹的日期", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], []);
    await complete(o.boxes[0]!, 5);
    await complete(o.boxes[1]!, 10);
    expect(await units(o)).toEqual([`A 包裹0 ${today()}`, `B 包裹0 ${today()}`]);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, "B 包裹2 2026-12-10"]);
  });
});

describe("这个包裹到底哪天到的", () => {
  it("有签收轨迹：照签收那一条，不照后面的", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], [[1, 0, 1]]);
    await track(o.boxes[0]!, 4, "派送中");
    await track(o.boxes[0]!, 5, "已签收，签收人：前台");
    await track(o.boxes[0]!, 9, "电子回单已上传");
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, o.boxes[0]!));
    await put(o, [[[0, 1], [1, 1]], []]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, `B 包裹1 ${D5}`]);
  });

  it("撤销过的「标完成」不算：照后来标的那次", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await complete(o.boxes[0]!, 5);
    await ensureStock(db);
    await put(o, [[], [[0, 1], [1, 1]]]);
    await ensureStock(db);
    expect((await undoCompletePackage(db, o.boxes[0]!)).ok).toBe(true);
    await complete(o.boxes[0]!, 12);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect((await units(o))[0]).toBe("A 包裹1 2026-12-12");
  });

  it("没有记录的包裹里补了一件：跟同一个包裹里的别的件一样", async () => {
    const o = await order([1, 1], ["delivered", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await gotOn(o, 0, 5);
    await put(o, [[[0, 2]], [[1, 1]]], { counts: [{ itemId: o.items[0]!, quantity: 2 }] });
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, `A 包裹1 ${D5}`, "B 包裹2 没到手"]);
  });

  it("填错的单号写过已签收，改对以后清掉的日期：挪走再挪回来也不找回来", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    const box = o.boxes[0]!;
    await track(box, 5, "已签收");
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, box));
    expect((await units(o))[0]).toBe(`A 包裹1 ${D5}`);
    // 改成对的单号；还没查到新单号的轨迹时，把件挪走
    expect((await setPackageTracking(db, box, { trackingNo: `JDARRFIX${n}` })).ok).toBe(true);
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, box));
    await put(o, [[], [[0, 1], [1, 1]]]);
    await ensureStock(db);
    // 新单号查到了：是 8 号签收的
    await track(box, 8, "妥投");
    await dropOtherArrival(db, box);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect((await units(o))[0]).toBe("A 包裹1 2026-12-08");
  });
});

describe("没动过的不变", () => {
  it("同一个包裹里的别的件、卖出的件，日期都不变", async () => {
    const o = await order([3, 1], ["delivered", "in_transit"], [[0, 0, 3], [1, 1, 1]]);
    await gotOn(o, 0, 5);
    // 后来才查到的签收轨迹，日子和记着的不一样：没动过的件不改
    await track(o.boxes[0]!, 7, "已签收");
    const [sold] = await db.select().from(stockUnits).where(and(eq(stockUnits.orderItemId, o.items[0]!), eq(stockUnits.seq, 1)));
    await ok("POST", "/api/sales", { channelId: (await db.select().from(salesChannels))[0]!.id, unitIds: [sold!.id], price: "300" });
    await put(o, [[[0, 2]], [[0, 1], [1, 1]]]);
    expect((await units(o)).filter((u) => u.startsWith("A")).sort()).toEqual([`A 包裹1 ${D5}`, `A 包裹1 ${D5}`, "A 包裹2 没到手"]);
    await put(o, [[[0, 3]], [[1, 1]]]);
    expect((await units(o)).filter((u) => u.startsWith("A"))).toEqual([`A 包裹1 ${D5}`, `A 包裹1 ${D5}`, `A 包裹1 ${D5}`]);
    expect(await db.$count(events)).toBe(1);
  });
});

describe("没选包裹的件，跟着整单算到手，后来发现没到齐", () => {
  /** 两件，只有一件选了包裹；第二个包裹还在路上 */
  const half = () => order([2], ["delivered", "in_transit"], [[0, 0, 1]]);
  const inHand = async (o: Order) => (await units(o)).filter((u) => !u.endsWith("没到手")).length;
  const undo = (o: Order) => ok("POST", `/api/packages/${o.boxes[1]}/complete/undo`, {});

  it("标完成点错了、又撤销：退回在途，不留下到手日期", async () => {
    const o = await half();
    const was = await units(o);
    await ok("POST", `/api/packages/${o.boxes[1]}/complete`, {});
    expect(await inHand(o)).toBe(2);
    await undo(o);
    expect(await units(o)).toEqual(was);
  });
  it("删掉还在路上的包裹、又恢复：退回在途", async () => {
    const o = await order([2], ["delivered", "delivered", "in_transit"], [[0, 0, 1]]);
    const was = await units(o);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.boxes[2] }] });
    expect(await inHand(o)).toBe(2);
    const [t] = (await ok("GET", "/api/trash")).items as { id: string }[];
    await ok("POST", "/api/trash/restore", { ids: [t!.id] });
    expect(await units(o)).toEqual(was);
  });
  const list = async (o: Order) => {
    const [u] = await db.select({ id: stockUnits.id }).from(stockUnits).where(and(eq(stockUnits.orderItemId, o.items[0]!), isNull(stockUnits.packageId)));
    const [channel] = await db.select({ id: salesChannels.id }).from(salesChannels);
    await ok("POST", "/api/stock/list", { channelIds: [channel!.id], unitIds: [u!.id], price: "300" });
  };
  it("记的那一笔内容空了（旧账本恢复来的）：不退，对账也不报错", async () => {
    const o = await half();
    await ok("POST", `/api/packages/${o.boxes[1]}/complete`, {});
    expect(await inHand(o)).toBe(2);
    await db.update(auditLogs).set({ diff: null }).where(eq(auditLogs.action, "stock.whole_order"));
    await undo(o);
    expect(await inHand(o)).toBe(2);
  });
  it("算到手以后上架了的，撤销以后还在手", async () => {
    const o = await half();
    await ok("POST", `/api/packages/${o.boxes[1]}/complete`, {});
    await units(o);
    await list(o);
    await undo(o);
    expect(await inHand(o)).toBe(2);
  });
  it("还没到就上架了的：撤销以后和原来一样，在途", async () => {
    const o = await half();
    await list(o);
    const was = await units(o);
    expect(await inHand(o)).toBe(1);
    await ok("POST", `/api/packages/${o.boxes[1]}/complete`, {});
    expect(await inHand(o)).toBe(2);
    await undo(o);
    expect(await units(o)).toEqual(was);
  });
  it("到齐以后又加了一个在路上的包裹：到手的不退", async () => {
    const o = await half();
    await ok("POST", `/api/packages/${o.boxes[1]}/complete`, {});
    const was = await units(o);
    const [p] = await db.insert(packages).values({ carrier: "佐川急便", trackingNo: "DEMO-LATER-1", stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o.id, packageId: p!.id });
    await refreshOrderStatus(db, o.id);
    expect(await units(o)).toEqual(was);
  });
  it("到齐以后合并了一张还在路上的单：到手的不退", async () => {
    const o = await half();
    await ok("POST", `/api/packages/${o.boxes[1]}/complete`, {});
    const was = await units(o);
    const other = await order([1], ["in_transit"], []);
    const [{ orderNo }] = await db.select({ orderNo: orders.orderNo }).from(orders).where(eq(orders.id, o.id)) as [{ orderNo: string }];
    await db.update(orders).set({ orderNo: `订单编号 ${orderNo}`, mergeKey: `Amazon.co.jp｜订单编号 ${orderNo}` }).where(eq(orders.id, other.id));
    await ok("POST", "/api/orders/merge", { keepId: o.id, dropIds: [other.id] });
    expect((await units(o)).filter((u) => !u.endsWith("没到手"))).toEqual(was);
  });
  it("点了「确认履约已齐」、又撤销：退回在途", async () => {
    const o = await order([2], ["delivered"], [[0, 0, 1]]);
    const was = await units(o);
    expect(await inHand(o)).toBe(1);
    await ok("POST", `/api/orders/${o.id}/confirm-fulfillment`, {});
    expect(await inHand(o)).toBe(2);
    await ok("POST", `/api/orders/${o.id}/confirm-fulfillment/undo`, {});
    expect(await units(o)).toEqual(was);
  });
});

it("新加的包裹排在原来的后面，电脑的钟往回拨过也一样；一次加几个的按填的顺序", async () => {
  const o = await order([1], ["delivered", "in_transit"], [[0, 0, 1]]);
  await db.update(orderPackages).set({ createdAt: new Date(Date.now() + 60_000) }).where(eq(orderPackages.packageId, o.boxes[1]!));
  const r = (await put(o, [[[0, 1]], []], { parcels: [...bodyIn(o, [[[0, 1]], []]).parcels, { trackingNo: "JDNEW1", items: [] }, { trackingNo: "JDNEW2", items: [] }] })) as { view: ParcelsView };
  expect(r.view.parcels.map((p) => p.trackingNo?.replace(/^JDARR\d+X/, "原来第 "))).toEqual(["原来第 1", "原来第 2", "JDNEW1", "JDNEW2"]);
});

describe("改成没选包裹、却留在原处的，存完说一声", () => {
  /** 打开、存、再看：卡片上写什么 */
  const said = async (o: Order, shares: [number, number][][], more: Partial<ParcelsIn> = {}) => {
    const opened = await view(o);
    const form: ParcelsForm = { ...formOf(opened), put: Object.fromEntries(o.items.map((id, l) => [id, Object.fromEntries(shares.flatMap((list, b) => list.filter(([x]) => x === l).map(([, q]) => [o.boxes[b]!, q])))])) };
    const before = new Map(opened.items.map((i) => [i.name, stayingText(opened, form, i.id).split("。")[0]!.replaceAll("存了也", "").split("；").filter(Boolean)] as const));
    const r = (await put(o, shares, more)) as { view: ParcelsView };
    const after = stayedText(opened, bodyIn(o, shares), r.view);
    // 保存之前编辑框里说的，和存完真留下的一样；说不准在哪个包裹的，件数对得上
    for (const [name, lines] of before) {
      const left = after.flatMap((x) => (x.startsWith(`「${name}」`) ? [x.slice(name.length + 2).split("。")[0]!] : []));
      if (lines[0]?.includes("原来的包裹")) expect(lines).toEqual([`有 ${left.reduce((sum, x) => sum + Number(/\d+/.exec(x)![0]), 0)} 件挪不出来，还留在原来的包裹`]);
      else expect(lines).toEqual(left);
    }
    return after;
  };
  const channel = async () => (await db.select().from(salesChannels))[0]!.id;
  const ids = async (o: Order, item: number) => (await db.select().from(stockUnits).where(eq(stockUnits.orderItemId, o.items[item]!)).orderBy(asc(stockUnits.seq))).map((u) => u.id);

  it("上架、卖出、验过货的各说各的；没动过的拿出来了，不说", async () => {
    const o = await order([2, 1, 2], ["delivered", "in_transit"], [[0, 0, 2], [1, 0, 1], [2, 0, 2]]);
    const [a] = await ids(o, 0);
    const [b] = await ids(o, 1);
    const c = await ids(o, 2);
    await ok("POST", "/api/stock/list", { channelIds: [await channel()], unitIds: [a], price: "300" });
    await ok("POST", "/api/sales", { channelId: await channel(), unitIds: [b], price: "300" });
    await ok("POST", "/api/stock/check", { unitIds: c, state: "done" });
    const want = [
      "「DEMO A」有 1 件已经上架，还留在包裹 1。要挪走就直接选另一个包裹。",
      "「DEMO B」有 1 件已经卖出，还留在包裹 1。要挪走就直接选另一个包裹。",
      "「DEMO C」有 2 件验过货了，还留在包裹 1。要挪走就直接选另一个包裹。",
    ];
    expect((await said(o, [[], []])).sort()).toEqual(want);
    // 再改一次还是挪不走，照样说
    expect((await said(o, [[], []])).sort()).toEqual(want);
    // 说的和卡片上列的一样
    expect((await view(o)).parcels.map((p) => p.items.map((s) => s.quantity).sort())).toEqual([[1, 1, 2], []]);
  });

  it("三个包裹、有动过的有没动过的：先拿没动过的，留下的说得对", async () => {
    const o = await order([3, 2], ["delivered", "delivered", "in_transit"], [[0, 0, 2], [0, 1, 1], [1, 0, 1], [1, 1, 1]]);
    const a = await ids(o, 0);
    await ok("POST", "/api/stock/list", { channelIds: [await channel()], unitIds: a.slice(0, 1), price: "300" });
    await ok("POST", "/api/stock/check", { unitIds: await ids(o, 1), state: "done" });
    // 第一样全拿出来：没动过的两件拿走，上架的留下；第二样一件挪去包裹 3，另一件没定
    expect(await said(o, [[], [], [[1, 1]]])).toHaveLength(2);
    expect(await said(o, [[[0, 1]], [], [[0, 2], [1, 2]]])).toEqual([]);
  });

  it("验过货、可包裹还没到的：拿得出来，保存前后都不说", async () => {
    const o = await order([2], ["in_transit", "in_transit"], [[0, 0, 2]]);
    await ok("POST", "/api/stock/check", { unitIds: (await ids(o, 0)).slice(0, 1), state: "done" });
    expect(await said(o, [[[0, 1]], []])).toEqual([]);
  });

  it("照提示直接选另一个包裹：挪得过去，也不再说", async () => {
    const o = await order([1, 1, 1], ["delivered", "in_transit"], [[0, 0, 1], [1, 0, 1], [2, 0, 1]]);
    await ok("POST", "/api/stock/list", { channelIds: [await channel()], unitIds: await ids(o, 0), price: "300" });
    await ok("POST", "/api/sales", { channelId: await channel(), unitIds: await ids(o, 1), price: "300" });
    await ok("POST", "/api/stock/check", { unitIds: await ids(o, 2), state: "done" });
    expect(await said(o, [[], [[0, 1], [1, 1], [2, 1]]])).toEqual([]);
    expect(await units(o)).toEqual(["A 包裹2 没到手", "B 包裹2 没到手", "C 包裹2 没到手"]);
  });

  it("只改价格、只拿出没动过的：不说", async () => {
    const o = await order([2], ["delivered", "in_transit"], [[0, 0, 2]]);
    await ok("POST", "/api/stock/list", { channelIds: [await channel()], unitIds: [(await ids(o, 0))[0]!], price: "300" });
    expect(await said(o, [[[0, 2]], []], { prices: [{ itemId: o.items[0]!, unitPrice: "90" }] })).toEqual([]);
    expect(await said(o, [[[0, 1]], []])).toEqual([]);
    expect((await units(o)).sort()).toEqual([`A 包裹0 没到手`, `A 包裹1 ${today()}`]);
  });

  it("页面上存：写得出来；回应断了，再点一次保存也写得出来", async () => {
    const o = await order([1], ["delivered", "in_transit"], [[0, 0, 1]]);
    await ok("POST", "/api/stock/list", { channelIds: [await channel()], unitIds: await ids(o, 0), price: "300" });
    let lost = true;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const x = await call(db, init.method ?? "GET", url, init.body ? JSON.parse(String(init.body)) : undefined);
      if (lost && init.method === "PUT") throw new TypeError("Failed to fetch");
      return new Response(x.text, { status: x.status });
    });
    const save = (v: ParcelsView, f: ParcelsForm) => {
      const b = bodyOf(v, f);
      if (!b.ok) throw new Error(b.message);
      return trySave(v, f, b.body);
    };
    try {
      const opened = await view(o);
      const first = await save(opened, moveAll(opened, formOf(opened), o.items[0]!, ""));
      if ("done" in first) throw new Error("回应断了，不该算存好");
      expect(first.text).toContain("再点");
      lost = false;
      const again = await save(first.view, first.form);
      expect("done" in again && again.done.stayed).toEqual(["「DEMO A」有 1 件已经上架，还留在包裹 1。要挪走就直接选另一个包裹。"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("删掉签收了的包裹，里面的放到了别处，又恢复", () => {
  /** 没有任何记录的老包裹：日期只记在件上 */
  const signed = async (o: Order, box: number, day: number) => {
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, o.boxes[box]!));
    await ensureStock(db);
    await db.update(stockUnits).set({ receivedAt: at(day) }).where(eq(stockUnits.packageId, o.boxes[box]!));
  };
  const remove = async (o: Order, box: number) => {
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.boxes[box] }] });
    const [t] = (await ok("GET", "/api/trash")).items as { id: string }[];
    return () => ok("POST", "/api/trash/restore", { ids: [t!.id] });
  };
  const second = (o: Order): Order => ({ ...o, boxes: [o.boxes[1]!] });

  it("再放回来：还是原来那天", async () => {
    const o = await order([1, 1], ["in_transit", "in_transit"], [[0, 0, 1], [1, 1, 1]]);
    await signed(o, 0, 5);
    const restore = await remove(o, 0);
    await put(second(o), [[[0, 1], [1, 1]]]);
    expect(await units(o)).toEqual(["A 包裹2 没到手", "B 包裹2 没到手"]);
    await restore();
    expect(await units(o)).toEqual(["A 包裹2 没到手", "B 包裹2 没到手"]);
    await put(o, [[[0, 1]], [[1, 1]]]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`, "B 包裹2 没到手"]);
  });

  it("放到的那个包裹也签收了：恢复以后，那边的日期不变", async () => {
    const o = await order([1], ["in_transit", "in_transit"], [[0, 0, 1]]);
    await signed(o, 0, 5);
    const restore = await remove(o, 0);
    await put(second(o), [[[0, 1]]]);
    await signed(o, 1, 8);
    await restore();
    expect(await units(o)).toEqual(["A 包裹2 2026-12-08"]);
    await put(o, [[[0, 1]], []]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`]);
  });

  it("期间件数改少、里面那一件没了：恢复以后再放进来的，还是包裹原来那天", async () => {
    const o = await order([2], ["in_transit", "in_transit"], [[0, 0, 1], [0, 1, 1]]);
    await signed(o, 0, 5);
    await signed(o, 1, 8);
    const restore = await remove(o, 0);
    await put(second(o), [[[0, 1]]], { counts: [{ itemId: o.items[0]!, quantity: 1 }] });
    expect(await units(o)).toEqual(["A 包裹2 2026-12-08"]);
    await restore();
    await put(o, [[[0, 1]], []]);
    expect(await units(o)).toEqual([`A 包裹1 ${D5}`]);
  });
});

describe("同一箱一起标完成", () => {
  it("撤销、再标、删了一个又恢复、再撤销：每件都回到原样", async () => {
    const a = await order([2], ["at_warehouse"], []);
    const b = await order([1, 1], ["at_warehouse", "delivered"], [[0, 0, 1], [1, 1, 1]]);
    await gotOn(b, 1, 3);
    const box = [b.boxes[0]!, a.boxes[0]!];
    for (const packageId of box) await db.insert(packageForwarding).values({ packageId, forwarder: "jchere", warehouse: "DEMO 仓" });
    await ok("POST", "/api/consolidations", { packageIds: box, trackingNo: "JD9600000777", carrier: "京东" });
    const all = async () => [...(await units(a)), ...(await units(b)), ...(await db.select({ stage: packages.stage }).from(packages).orderBy(asc(packages.trackingNo))).map((p) => p.stage)];
    const finish = async () => {
      expect((await ok("POST", `/api/packages/${box[0]}/complete`, {})).boxmates).toEqual([box[1]]);
      await ok("POST", `/api/packages/${box[1]}/complete`, {});
    };
    const undo = async () => { for (const id of box) await ok("POST", `/api/packages/${id}/complete/undo`, {}); };
    const before = await all();
    await finish();
    const done = await all();
    expect(done.slice(0, 4)).toEqual([`A 包裹1 ${today()}`, `A 包裹1 ${today()}`, `A 包裹1 ${today()}`, "B 包裹2 2026-12-03"]);
    await undo();
    expect(await all()).toEqual(before);
    await finish();
    expect(await all()).toEqual(done);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: b.id, packageId: box[0] }] });
    const [t] = (await ok("GET", "/api/trash")).items as { id: string }[];
    await ok("POST", "/api/trash/restore", { ids: [t!.id] });
    expect(await all()).toEqual(done);
    await undo();
    expect(await all()).toEqual(before);
  });
});
