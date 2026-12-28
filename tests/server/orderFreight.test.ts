/* eslint-disable @typescript-eslint/no-explicit-any */
/** 新增订单时填运费（v3.13.0）：存成包裹的转运费、算进成本；没单号的、几个包裹的、撞上旧单的。数据是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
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

  it("小数写得太长：说清楚，不是存到一半出错；4 位以内照存", async () => {
    const bad = await make({ orderNo: "DEMO-F-9", parcels: [{ items: [item("DEMO 灯")], fee: { amount: "12.34567" } }] });
    expect([bad.status, bad.json.field, bad.json.message]).toEqual([400, "parcels", "这一单的运费最多写 4 位小数"]);
    const ok = await make({ orderNo: "DEMO-F-9", parcels: [{ items: [item("DEMO 灯")], fee: { amount: "12.3456" } }] });
    expect(await costs(ok.json.package.id)).toEqual([["forwarding_fee", "12.3456", "CNY", DAY]]);
  });

  it("没单号的收到发货信：填进原来那个包裹，运费跟着，成本只算一遍", async () => {
    const no = "250-9700001-1000001";
    const r = await make({ platform: "Amazon.co.jp", orderNo: no, amount: "100", parcels: [{ items: [item("DEMO 保温杯 480ml")], fee: { amount: "30" } }] });
    const sent = async (n: number, more: string) => {
      const m = await upsertSourceRecord(db, {
        source: "qq_mail", externalId: `demo-f-${n}`, receivedAt: new Date(Date.now() - (5 - n) * 86_400_000), subject: "已发货：“DEMO”", sender: "shipment-tracking@amazon.co.jp",
        rawText: `amazon.co.jp\n订单编号 ${no}\n* DEMO 保温杯 480ml\n数量: 1\n900 JPY\n${more}`,
      });
      if (!m.inserted) throw new Error("没存进去");
      expect(await processSourceRecord(db, m.record.id)).toMatchObject({ ok: true });
      return (await call(db, "GET", `/api/orders/${r.json.order.id}`)).json.order.packages.map((p: any) => [p.id, p.trackingNo, p.stage]);
    };
    // 先来的信只有亚马逊自己的包裹编号，后来的才有快递单号
    expect(await sent(1, `追踪包裹\n[https://www.amazon.co.jp/progress-tracker/package?orderId=${no}&packageIndex=0&shipmentId=DEMOa1&vt=NOTIFICATIONS]\n`)).toEqual([[r.json.package.id, null, "in_transit"]]);
    expect(await sent(2, "承运商：京东\n运单号：JD9700000001\n")).toEqual([[r.json.package.id, "JD9700000001", "in_transit"]]);
    expect(await costs(r.json.package.id)).toEqual([["forwarding_fee", "30", "CNY", DAY]]);
    expect(Number((await total(r.json.order.id)).cost)).toBe(130);
  });

  it("删掉、恢复：几个包裹的运费原样回来，不多不少", async () => {
    const r = await make({ orderNo: "DEMO-F-10", amount: "100", parcels: [{ trackingNo: "DEMOF10A", items: [item("DEMO 灯")], fee: { amount: "9" } }, { items: [item("DEMO 杯")], fee: { amount: "4" } }] });
    const id = r.json.order.id;
    const rows = r.json.order.packages.map((p: any) => ({ orderId: id, packageId: p.id }));
    expect(Number((await total(id)).cost)).toBe(113);
    for (const items of [rows.slice(0, 1), rows]) {
      const gone = await call(db, "POST", "/api/shipments/delete", { items, withBill: false });
      expect(gone.json.deleted).toHaveLength(items.length);
      const back = await call(db, "POST", "/api/trash/restore", { ids: gone.json.deleted.map((e: any) => e.id) });
      expect(back.json.failed).toEqual([]);
      expect(Number((await total(id)).cost)).toBe(113);
    }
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
