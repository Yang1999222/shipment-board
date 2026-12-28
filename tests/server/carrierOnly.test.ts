/** 信里只写了哪家在送、没写单号（v3.13.0）：记到已有的包裹上，不每来一封就多一个空包裹。单号是编的。 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, packages } from "../../server/db/schema.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";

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
