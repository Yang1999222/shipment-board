/** v3.11.0 一单分几个包裹：每个包裹的那一行只写它自己装的。数据是编的。 */
import { eq, sql } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { trackWrites } from "../../server/db/writeEpoch.ts";
import { mediaImages, orderItemAllocations, orderItems, packageForwarding, packages } from "../../server/db/schema.ts";
import { orderListBody } from "../../server/routes/orders.ts";
import { DEFAULT_PRIVACY } from "../../src/lib/aiCatalog.ts";
import { runTool } from "../../server/services/ai/chat.ts";
import { explainContext } from "../../server/services/ai/explain.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { buildBill } from "../../server/services/bill.ts";
import { createBox, listBoxes } from "../../server/services/consolidations.ts";
import { mainThumbsFor } from "../../server/services/mediaImages.ts";
import { createOrder, getOrder, linkPackage } from "../../server/services/orders.ts";
import { boardOrderListJson, dropListSnapshot, listSnapshotStats, noteOrderListChange } from "../../server/services/orders/listSnapshot.ts";
import { readParcels } from "../../server/services/orders/parcels.ts";
import { listOrders } from "../../server/services/orders/queries.ts";
import { deleteShipments, restoreTrash } from "../../server/services/trash.ts";
import { thumbOf } from "../../src/lib/imagesApi.ts";
import type { ApiOrder } from "../../src/lib/ordersApi.ts";
import { enrichShipmentWithOrderDetail } from "../../src/lib/orderTimeline.ts";
import { apiOrderToShipments } from "../../src/lib/serverOrders.ts";
import { cnyTotal } from "../../src/lib/warehousesApi.ts";

const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";

let db: AppDb;
let orderId: string;
let p1: string;
let p2: string;
let item: Record<string, string>;

/** 两个包裹的一单；goods：商品名 → 件数 */
async function order(goods: Record<string, number>, no = "DEMO-250-1") {
  const made = await createOrder(db, {
    platform: "Amazon.co.jp", orderNo: no, amount: "3000", currency: "JPY", orderedAt: "2026-12-01T00:00:00.000Z",
    items: Object.entries(goods).map(([name, quantity]) => ({ name, quantity })),
    package: { carrier: "DHL", trackingNo: `${no}-A`, stage: "in_transit" },
    actor: "test",
  });
  const id = made.order!.id;
  const second = await linkPackage(db, id, { carrier: "UPS", trackingNo: `${no}-B`, stage: "in_transit" });
  const rows = await db.select().from(orderItems).where(eq(orderItems.orderId, id));
  return { id, p1: made.order!.packages![0]!.id, p2: second!.id, item: Object.fromEntries(rows.map((r) => [r.name, r.id])) };
}
const use = (o: Awaited<ReturnType<typeof order>>) => void ({ id: orderId, p1, p2, item } = o);

/** 哪件在哪个包裹 */
async function put(...rows: [name: string, packageId: string, quantity: number][]) {
  const r = await replaceOrderAllocations(db, orderId, { allocations: rows.map(([name, packageId, quantity]) => ({ orderItemId: item[name]!, packageId, quantity })) });
  expect(r.ok).toBe(true);
}
const list = async () => (JSON.parse(await boardOrderListJson(db)) as { orders: ApiOrder[] }).orders;
/** 清单里的一行一行 */
const lines = async () => (await list()).flatMap(apiOrderToShipments);
const line = async (packageId: string) => (await lines()).find((s) => s.serverPackageId === packageId)!;
/** 详情页读到整单以后的那一行 */
const detail = async (packageId: string) => enrichShipmentWithOrderDetail(await line(packageId), JSON.parse(JSON.stringify(await getOrder(db, orderId))));

let client: PGlite;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  trackWrites(client, db);
});
afterAll(() => client.close());
beforeEach(async () => {
  await db.execute(sql`TRUNCATE orders, packages, consolidations, deleted_shipments CASCADE`);
  dropListSnapshot(db);
});

describe("每个包裹写什么", () => {
  it("两样各在一个包裹：各写各的名字和件数，金额都是整单的；详情页一样", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 2 }));
    await put([CUP, p1, 1], [LAMP, p2, 2]);
    expect(await line(p1)).toMatchObject({ name: CUP, item: CUP, products: [CUP], expectedItemUnits: 1, amount: "¥3,000", packed: { itemIds: [item[CUP]], units: 1 } });
    expect(await line(p2)).toMatchObject({ name: LAMP, item: LAMP, products: [LAMP], expectedItemUnits: 2, amount: "¥3,000", packed: { itemIds: [item[LAMP]], units: 2 } });
    expect(await detail(p2)).toMatchObject({ name: LAMP, item: LAMP, products: [LAMP], expectedItemUnits: 2, packed: { units: 2 } });
  });

  it("没分过的和以前一样：整单第一件、整单件数，没有多出来的一项", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 2 }));
    const [o] = await list();
    expect(o!.packages!.some((p) => "contents" in p || "left" in p)).toBe(false);
    for (const s of apiOrderToShipments(o!)) {
      expect(s).toMatchObject({ item: o!.items![0]!.name, products: o!.items!.map((i) => i.name), expectedItemUnits: 3 });
      expect("packed" in s).toBe(false);
    }
  });

  it("还没分到东西的包裹：写还没分出去的几样；都分完了，写整单的", async () => {
    use(await order({ [CUP]: 3, [LAMP]: 2, "DEMO 鼠标": 1 }));
    const was = await line(p2);
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.id, item["DEMO 鼠标"]!));
    await put([CUP, p1, 1]);
    expect(await line(p1)).toMatchObject({ item: CUP, expectedItemUnits: 1 });
    expect((await line(p1)).packed).not.toHaveProperty("left");
    for (const s of [await line(p2), await detail(p2)]) {
      expect([...s.products!].sort()).toEqual([CUP, LAMP].sort());
      expect(s).toMatchObject({ expectedItemUnits: 4, packed: { units: 4, left: true } });
    }
    await put([CUP, p1, 3], [LAMP, p1, 1]);
    expect(await line(p2)).toMatchObject({ item: LAMP, expectedItemUnits: 1, packed: { left: true } });
    await put([CUP, p1, 3], [LAMP, p1, 2]);
    expect({ ...(await line(p2)), rowVersion: 0 }).toEqual({ ...was, rowVersion: 0 });
  });

  it("另一个包裹取消了：剩下这个还是只写它自己装的，和「包裹和商品」卡片一样；取消的那个不写没分出去的", async () => {
    use(await order({ [CUP]: 3, [LAMP]: 2 }));
    await put([CUP, p1, 1]);
    await db.update(packages).set({ stage: "cancelled" }).where(eq(packages.id, p2));
    const s = await line(p1);
    expect(s).toMatchObject({ expectedItemUnits: 1, packed: { units: 1 } });
    expect(s.packed).not.toHaveProperty("left");
    const card = await readParcels(db, orderId);
    const units = card.ok ? card.view.parcels.map((p) => p.items.reduce((n, i) => n + i.quantity, 0)) : [];
    expect(units).toEqual([1, 0]);
    expect((await line(p2)).packed).toBeUndefined();
  });

  it("同一样被记了两行：不当成还没分出去的；两行都分在一个包裹里，名字只写一遍", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1 }));
    const [again] = await db.insert(orderItems).values({ orderId, name: CUP, quantity: 1 }).returning({ id: orderItems.id });
    await put([CUP, p1, 1]);
    expect(await line(p2)).toMatchObject({ item: LAMP, expectedItemUnits: 1, packed: { itemIds: [item[LAMP]], left: true } });
    await db.insert(orderItemAllocations).values({ orderItemId: again!.id, packageId: p1, quantity: 1 });
    dropListSnapshot(db);
    expect(await line(p1)).toMatchObject({ name: CUP, item: CUP, products: [CUP] });
  });

  it("一单里的第几个包裹、一共几个", async () => {
    use(await order({ [CUP]: 1 }));
    expect((await lines()).map((s) => [s.serverPackageId, s.packageNo, s.packageTotal])).toEqual([[p1, 1, 2], [p2, 2, 2]]);
  });

  it("就一个包裹的单，没分过、都分在里面的写整单的；只分了一部分，写分到的", async () => {
    const o = await createOrder(db, { platform: "Amazon.co.jp", orderNo: "DEMO-250-9", items: [{ name: CUP }, { name: LAMP }], package: { trackingNo: "DEMO0009A", stage: "in_transit" }, actor: "test" });
    orderId = o.order!.id;
    p1 = o.order!.packages![0]!.id;
    item = Object.fromEntries((await getOrder(db, orderId))!.items.map((i) => [i.name, i.id]));
    const was = await line(p1);
    await put([CUP, p1, 1], [LAMP, p1, 1]);
    expect({ ...(await line(p1)), rowVersion: 0 }).toEqual({ ...was, rowVersion: 0 });
    await put([CUP, p1, 1]);
    expect(await line(p1)).toMatchObject({ item: CUP, expectedItemUnits: 1 });
  });

  it("一个包裹两样：两样都写，搜哪样都找得到；短名字写「等 2 样」", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 2, "DEMO 鼠标": 1 }));
    await put([CUP, p1, 1], [LAMP, p1, 2], ["DEMO 鼠标", p2, 1]);
    const s = await line(p1);
    expect(s).toMatchObject({ expectedItemUnits: 3, packed: { units: 3 } });
    expect([...s.products!].sort()).toEqual([CUP, LAMP].sort());
    expect(s.item).toBe(s.products!.join("、"));
    expect(s.name).toBe(`${s.products![0]} 等 2 样`);
  });

  it("一样分在两个包裹：名字一样，件数各写各的", async () => {
    use(await order({ [CUP]: 3 }));
    await put([CUP, p1, 1], [CUP, p2, 2]);
    expect([(await line(p1)).expectedItemUnits, (await line(p2)).expectedItemUnits]).toEqual([1, 2]);
  });

  it("取消了的商品：同一个包裹里还有别的就不写它；只装了它的照写，不写成别的包裹里的货", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1, "DEMO 鼠标": 1 }));
    await put([CUP, p1, 1], [LAMP, p1, 1], ["DEMO 鼠标", p2, 1]);
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.id, item[LAMP]!));
    expect(await line(p1)).toMatchObject({ item: CUP, expectedItemUnits: 1 });
    await db.update(orderItems).set({ cancelled: true }).where(eq(orderItems.id, item["DEMO 鼠标"]!));
    expect(await line(p2)).toMatchObject({ item: "DEMO 鼠标" });
  });
});

describe("列表跟着分配变", () => {
  it("只改了分配：只重查这一单，和整张重查的一样，读缓存也不给旧的", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1 }));
    const other = await order({ [CUP]: 1 }, "DEMO-250-2");
    const read = async () => (await orderListBody(db, "board")).json;
    await read();
    const was = { ...listSnapshotStats };
    // 直接改表、不碰订单行：记一笔才看得见
    await db.transaction(async (tx) => {
      await tx.insert(orderItemAllocations).values([{ orderItemId: item[CUP]!, packageId: p1, quantity: 1 }, { orderItemId: item[LAMP]!, packageId: p2, quantity: 1 }]);
      await noteOrderListChange(tx, [orderId]);
    });
    const now = JSON.parse(await read()) as { orders: ApiOrder[] };
    expect(listSnapshotStats).toMatchObject({ full: was.full, patchedOrders: was.patchedOrders + 1 });
    expect(now.orders.find((o) => o.id === orderId)!.packages!.map((p) => [p.id, p.contents])).toEqual([[p1, [{ itemId: item[CUP], quantity: 1 }]], [p2, [{ itemId: item[LAMP], quantity: 1 }]]]);
    expect(now.orders.find((o) => o.id === other.id)!.packages!.some((p) => p.contents)).toBe(false);
    const byId = (rows: { id: string }[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(byId(now.orders)).toEqual(byId(JSON.parse(JSON.stringify(await listOrders(db, {}, "board")))));
  });

  it("在「商品分配」里换过来、清空：列表都跟着变", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1 }));
    const whole = (await line(p1)).item;
    await put([CUP, p1, 1], [LAMP, p2, 1]);
    expect([(await line(p1)).item, (await line(p2)).item]).toEqual([CUP, LAMP]);
    await put([LAMP, p1, 1], [CUP, p2, 1]);
    expect([(await line(p1)).item, (await line(p2)).item]).toEqual([LAMP, CUP]);
    await put();
    expect([(await line(p1)).item, (await line(p2)).item]).toEqual([whole, whole]);
  });

  it("删掉一个包裹、再从最近删除恢复：分配跟着没了又回来，和整张重查的一样", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1 }));
    await put([CUP, p1, 1], [LAMP, p2, 1]);
    const same = async () => expect(await list()).toEqual(JSON.parse(JSON.stringify(await listOrders(db, {}, "board"))));
    await same();
    const whole = { ...listSnapshotStats }.full;
    const gone = await deleteShipments(db, [{ orderId, packageId: p2 }], { actor: "test" });
    await same();
    expect((await list())[0]!.packages).toHaveLength(1);
    // 那个包裹里的台灯不算到剩下这个里
    expect(await line(p1)).toMatchObject({ item: CUP, expectedItemUnits: 1 });
    await restoreTrash(db, gone.ok ? gone.deleted.map((d) => d.id) : [], { actor: "test" });
    await same();
    expect((await line(p2)).item).toBe(LAMP);
    expect(listSnapshotStats.full).toBe(whole);
  });

  it("只分了一个包裹：另一个跟着写还没分出去的，和整张重查的一样", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1 }));
    await list();
    const whole = listSnapshotStats.full;
    await put([CUP, p1, 1]);
    const now = await list();
    expect(listSnapshotStats.full).toBe(whole);
    expect(now[0]!.packages!.map((p) => [p.contents, p.left])).toEqual([[[{ itemId: item[CUP], quantity: 1 }], undefined], [undefined, [{ itemId: item[LAMP], quantity: 1 }]]]);
    expect(now).toEqual(JSON.parse(JSON.stringify(await listOrders(db, {}, "board"))));
  });

  it("不带 view 的列表、订单详情也带着", async () => {
    use(await order({ [CUP]: 1, [LAMP]: 1 }));
    await put([CUP, p1, 1], [LAMP, p2, 1]);
    const want = [[{ itemId: item[CUP], quantity: 1 }], [{ itemId: item[LAMP], quantity: 1 }]];
    expect((await listOrders(db))[0]!.packages.map((p) => p.contents)).toEqual(want);
    expect((await getOrder(db, orderId))!.packages.map((p) => p.contents)).toEqual(want);
  });
});

it("钱只算一份：账单、转运仓库合计和分之前一样", async () => {
  use(await order({ [CUP]: 1, [LAMP]: 1 }));
  const money = async () => {
    const bill = await buildBill(db, { year: 2026 });
    return { bill: bill.orders.map((o) => o.amount), sum: cnyTotal((await lines()).map((s) => ({ s, stage: "at_warehouse" as const }))) };
  };
  const was = await money();
  await put([CUP, p1, 1], [LAMP, p2, 1]);
  expect(await money()).toEqual(was);
  expect(was.bill).toHaveLength(1);
});

it("商品图先用这个包裹里的商品的，没有再用整单的；整单那张是别的包裹里那件的，不显示", async () => {
  use(await order({ [CUP]: 1, [LAMP]: 1 }));
  await put([CUP, p1, 1], [LAMP, p2, 1]);
  const image = async (orderItemId: string | null, isMain: boolean) =>
    (await db.insert(mediaImages).values({ orderId, orderItemId, kind: "product", isMain, mimeType: "image/png", data: sql`'\\x00'::bytea`, byteSize: 1 } as never).returning({ id: mediaImages.id }))[0]!.id;
  const shown = async () => {
    const thumbs = await mainThumbsFor(db, [orderId]);
    return [thumbOf(await line(p1), thumbs), thumbOf(await line(p2), thumbs)];
  };
  const whole = await image(null, false);
  expect(await shown()).toEqual([whole, whole]);
  const cup = await image(item[CUP]!, true);
  expect(await shown()).toEqual([cup, undefined]);
  const lamp = await image(item[LAMP]!, false);
  expect(await shown()).toEqual([cup, lamp]);
  await put();
  expect(await shown()).toEqual([cup, cup]);
});

it("AI 助手、AI 解读、合箱、最近删除，写的也是这个包裹装的", async () => {
  use(await order({ [CUP]: 1, [LAMP]: 1 }));
  await put([CUP, p1, 1], [LAMP, p2, 1]);
  const privacy = { ...DEFAULT_PRIVACY, allowProductName: true };
  const found = await runTool({ db, privacy, nowMs: Date.now(), refs: new Map(), pending: new Map() } as never, "search_shipments", { query: "DEMO-250-1-B" });
  expect(found).toContain(LAMP);
  expect(found).not.toContain(CUP);
  expect(await explainContext(db, p2)).toMatchObject({ products: [LAMP], amount: "JPY 3000（整单的，不只这个包裹）" });

  await db.update(packages).set({ stage: "at_warehouse" });
  await db.insert(packageForwarding).values([p1, p2].map((packageId) => ({ packageId, forwarder: "jchere", warehouse: "大阪仓" })));
  expect(await createBox(db, { packageIds: [p1, p2] })).toMatchObject({ ok: true });
  expect(Object.fromEntries((await listBoxes(db))[0]!.packages.map((p) => [p.id, p.name]))).toEqual({ [p1]: CUP, [p2]: LAMP });

  const other = await order({ [CUP]: 1, [LAMP]: 1 }, "DEMO-250-3");
  use(other);
  await put([CUP, p1, 1], [LAMP, p2, 1]);
  const gone = await deleteShipments(db, [{ orderId, packageId: p2 }], { actor: "test" });
  expect(gone.ok && gone.deleted.map((d) => d.title)).toEqual([LAMP]);
});
