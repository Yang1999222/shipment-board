/** 信里只写了哪家在送、没写单号（v3.13.0）：记到已有的包裹上，不每来一封就多一个空包裹。单号是编的。 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItemAllocations, orderItems, orderPackages, orders, packages } from "../../server/db/schema.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";
import { addFollowupLeg } from "../../server/services/packageLegs.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

let n = 0;
const order = async (pkg?: { trackingNo?: string; carrier?: string }) => (await createOrder(db, { platform: "Amazon.co.jp", orderNo: `DEMO-CO-${++n}`, items: [{ name: "DEMO 杯", quantity: 1 }], ...(pkg ? { package: pkg } : {}) })).order.id;
const boxes = (id: string) => db.select({ id: packages.id, no: packages.trackingNo, carrier: packages.carrier, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id));

/** 买了杯和灯，那家的包裹里只有杯 */
async function twoGoods(trackingNo: string, stage: string) {
  const id = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: `DEMO-CO-${++n}`, items: [{ name: "DEMO 杯", quantity: 1 }, { name: "DEMO 灯", quantity: 1 }], package: { trackingNo, carrier: "DHL" } })).order!.id;
  const [box] = await boxes(id);
  const cup = (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).find((i) => i.name === "DEMO 杯")!;
  await db.insert(orderItemAllocations).values({ orderItemId: cup.id, packageId: box!.id, quantity: 1 });
  await db.update(packages).set({ stage }).where(eq(packages.id, box!.id));
  return id;
}

it.each(["auto", "review"])("同一家来三封都没单号（%s）：只有一个包裹", async (linkSource) => {
  const id = await order();
  const first = await linkPackage(db, id, { carrier: "DHL", linkSource });
  for (const stage of ["in_transit", "delivered"] as const) expect((await linkPackage(db, id, { carrier: "dhl", stage, linkSource }))?.id).toBe(first?.id);
  // 没说是哪个包裹，送没送到不照它改
  expect(await boxes(id)).toMatchObject([{ no: null, stage: "in_transit" }]);
});

it("那家的包裹已经有单号：就是它，不另建；几个里先认还没到的", async () => {
  const id = await order({ trackingNo: "DEMO90000001", carrier: "DHL" });
  await linkPackage(db, id, { carrier: "DHL", stage: "delivered", linkSource: "auto", trackingNo: "DEMO90000002" });
  expect((await linkPackage(db, id, { carrier: "DHL", linkSource: "auto" }))?.trackingNo).toBe("DEMO90000001");
  expect(await boxes(id)).toHaveLength(2);
});

it("不知道哪家在送的空包裹：说的是它；写着别家的不动，照旧另建", async () => {
  const id = await order();
  const [bare] = [await linkPackage(db, id, { linkSource: "manual" })];
  expect((await linkPackage(db, id, { carrier: "DHL", linkSource: "auto" }))?.id).toBe(bare?.id);
  const other = await order({ trackingNo: "DEMO90000003", carrier: "Hermes" });
  await linkPackage(db, other, { carrier: "DHL", linkSource: "auto" });
  expect(await boxes(other)).toHaveLength(2);
});

it("人自己加的照加", async () => {
  const id = await order({ carrier: "DHL" });
  await linkPackage(db, id, { carrier: "DHL", linkSource: "manual" });
  expect(await boxes(id)).toHaveLength(2);
});

const stage = (id: string, to: string) => db.update(packages).set({ stage: to }).where(eq(packages.id, id));
const said = async (id: string, input: Parameters<typeof linkPackage>[2]) => {
  const pkg = await linkPackage(db, id, { carrier: "DHL", stage: "in_transit", linkSource: "auto", ...input });
  return (await boxes(id)).findIndex((b) => b.id === pkg?.id);
};

it("那家的包裹取消了：说的不是它，另建一个；再来一封还是新的那个", async () => {
  const id = await order({ trackingNo: "DEMO90000004", carrier: "DHL" });
  await stage((await boxes(id))[0]!.id, "cancelled");
  for (let i = 0; i < 2; i++) await said(id, {});
  expect((await boxes(id)).map((b) => b.stage).sort()).toEqual(["cancelled", "in_transit"]);
});

it("那家的包裹签收了：信说送到了、整单都到了的是它；还有货没到，又说发货的，是另一个", async () => {
  const whole = await order({ trackingNo: "DEMO90000005", carrier: "DHL" });
  await stage((await boxes(whole))[0]!.id, "delivered");
  expect(await said(whole, {})).toBe(0);

  const id = await twoGoods("DEMO90000006", "delivered");
  expect(await said(id, { arrived: true })).toBe(0);
  expect(await boxes(id)).toHaveLength(1);
  for (let i = 0; i < 2; i++) await said(id, {});
  expect((await boxes(id)).map((b) => b.stage).sort()).toEqual(["delivered", "in_transit"]);
});

it("同一家发了两个：信里写的那样不在已有的包裹里，是另一个；在里面的、没写商品的照旧是它", async () => {
  const id = await twoGoods("DEMO90000007", "in_transit");
  expect(await said(id, { items: [{ name: "DEMO 杯", quantity: 1 }] })).toBe(0);
  expect(await said(id, {})).toBe(0);
  expect(await boxes(id)).toHaveLength(1);
  for (let i = 0; i < 2; i++) await said(id, { items: [{ name: "DEMO 灯", quantity: 1 }] });
  expect(await boxes(id)).toHaveLength(2);
});

it("转运换了一家在送：商家的信写着前一段那家，说的还是这个包裹", async () => {
  const id = await order({ trackingNo: "DEMO90000008", carrier: "DHL" });
  const [box] = await boxes(id);
  await addFollowupLeg(db, box!.id, { carrier: "顺丰", trackingNo: "DEMOSF900001" });
  expect((await boxes(id))[0]!.carrier).not.toBe("DHL");
  expect(await said(id, {})).toBe(0);
  expect(await boxes(id)).toHaveLength(1);
});

it("只有一个待发货的，信说发货了：改成运输中，单子也跟着", async () => {
  const id = await order({ carrier: "DHL" });
  await stage((await boxes(id))[0]!.id, "pending_ship");
  await said(id, {});
  expect(await boxes(id)).toMatchObject([{ stage: "in_transit" }]);
  expect((await db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]!.status).toBe("运输中");
});
