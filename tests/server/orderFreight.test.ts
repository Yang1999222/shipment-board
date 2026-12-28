/* eslint-disable @typescript-eslint/no-explicit-any */
/** 新增订单时填运费（v3.13.0）：存成包裹的转运费、算进成本；没单号的、几个包裹的、撞上旧单的。数据是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

const DAY = "2026-12-01";
const make = (body: Record<string, unknown>) => call(db, "POST", "/api/orders", { platform: "Buy&Ship 转运", currency: "CNY", orderedAt: `${DAY}T00:00:00.000Z`, ...body });
const item = (name: string, unitPrice?: string) => ({ name, quantity: 1, unitPrice });
const costs = async (packageId: string) => (await call(db, "GET", `/api/packages/${packageId}/costs`)).json.costs.map((c: any) => [c.kind, c.amount, c.currency, c.paidDay]);
const total = async (orderId: string) => {
  await ensureStock(db);
  return (await call(db, "GET", "/api/stock/order-costs")).json.orders[orderId];
};

describe("运费", () => {
  it("一个包裹、两样物品：记成转运费，付款日是下单那天，成本加上它", async () => {
    const plain = await make({ orderNo: "DEMO-F-0", amount: "100", parcels: [{ trackingNo: "DEMOF0", items: [item("DEMO 灯"), item("DEMO 杯")] }] });
    const r = await make({ orderNo: "DEMO-F-1", amount: "100", parcels: [{ trackingNo: "DEMOF1", items: [item("DEMO 灯"), item("DEMO 杯")], fee: { amount: "30.5", currency: "CNY" } }] });
    expect(r.status).toBe(201);
    expect(r.json.order.amount).toBe("100.0000");
    expect(await costs(r.json.package.id)).toEqual([["forwarding_fee", "30.5", "CNY", DAY]]);
    const [a, b] = [await total(plain.json.order.id), await total(r.json.order.id)];
    const cny = (x: any) => Number(x.cny ?? x.cost ?? x.total ?? x);
    expect(Math.round((cny(b) - cny(a)) * 100) / 100).toBe(30.5);
  });

  it("还没单号：先有一个等单号的包裹，运费记在它上面；没填运费的照旧不建包裹", async () => {
    const none = await make({ orderNo: "DEMO-F-2", parcels: [{ items: [item("DEMO 灯")], fee: { amount: "0" } }] });
    expect([none.status, none.json.package]).toEqual([201, null]);
    const r = await make({ orderNo: "DEMO-F-3", parcels: [{ items: [item("DEMO 灯")], fee: { amount: "12" } }] });
    expect(r.json.order.packages).toHaveLength(1);
    expect(r.json.order.packages[0].trackingNo).toBeNull();
    expect(await costs(r.json.package.id)).toEqual([["forwarding_fee", "12", "CNY", DAY]]);
    // 后来补单号，填进这个包裹，运费还在
    const link = await call(db, "POST", "/api/forwarding/add-package", { trackingNo: "DEMOF3", orderId: r.json.order.id });
    expect(link.json).toMatchObject({ filled: true, packageId: r.json.package.id });
    expect(await costs(r.json.package.id)).toHaveLength(1);
  });

  it("几个包裹各记各的；看不出的一单都不建", async () => {
    const r = await make({ orderNo: "DEMO-F-4", parcels: [{ trackingNo: "DEMOF4A", items: [item("DEMO 灯")], fee: { amount: "8", currency: "USD" } }, { trackingNo: "DEMOF4B", items: [item("DEMO 杯")] }] });
    const of = (no: string) => r.json.order.packages.find((p: any) => p.trackingNo === no).id;
    expect(await costs(of("DEMOF4A"))).toEqual([["forwarding_fee", "8", "USD", DAY]]);
    expect(await costs(of("DEMOF4B"))).toEqual([]);
    const bad = await make({ orderNo: "DEMO-F-5", parcels: [{ items: [item("DEMO 灯")], fee: { amount: "包邮" } }] });
    expect([bad.status, bad.json.field]).toEqual([400, "parcels"]);
    expect((await call(db, "GET", "/api/orders")).json.orders.some((o: any) => o.orderNo === "DEMO-F-5")).toBe(false);
  });

  describe("订单号撞上旧单，进了核实队列", () => {
    const clash = async (no: string, parcel: Record<string, unknown>) => {
      const old = await make({ orderNo: no, items: [{ name: "DEMO 灯", quantity: 1 }] });
      const r = await make({ orderNo: no, parcels: [{ items: [item("DEMO 灯")], ...parcel }] });
      expect(r.status).toBe(409);
      return { orderId: old.json.order.id as string, review: r.json.reviewItemId as string };
    };
    const resolve = (id: string, body: Record<string, unknown>) => call(db, "POST", `/api/review-items/${id}/resolve`, body);

    it("并进旧单：运费跟着单号记过去", async () => {
      const c = await clash("DEMO-F-6", { trackingNo: "DEMOF6", fee: { amount: "9" } });
      const r = await resolve(c.review, { action: "link_existing", targetOrderId: c.orderId });
      expect(r.status).toBe(200);
      const order = (await call(db, "GET", `/api/orders/${c.orderId}`)).json.order;
      const pkg = order.packages.find((p: any) => p.trackingNo === "DEMOF6");
      expect(await costs(pkg.id)).toEqual([["forwarding_fee", "9", "CNY", DAY]]);
    });

    it("没单号没处记的：说一声，不悄悄丢掉", async () => {
      const c = await clash("DEMO-F-7", { fee: { amount: "9" } });
      const r = await resolve(c.review, { action: "link_existing", targetOrderId: c.orderId });
      expect(JSON.stringify(r.json)).toContain("运费 9 CNY 没有记");
    });

    it("选新建：运费也在", async () => {
      const c = await clash("DEMO-F-8", { trackingNo: "DEMOF8", fee: { amount: "9" } });
      const r = await resolve(c.review, { action: "split" });
      expect(r.status).toBe(200);
      const made = (await call(db, "GET", "/api/orders")).json.orders.filter((o: any) => o.orderNo === "DEMO-F-8" && o.id !== c.orderId);
      expect(made).toHaveLength(1);
      expect(await costs(made[0].packages[0].id)).toEqual([["forwarding_fee", "9", "CNY", DAY]]);
    });
  });
});
