/** v2.11.0 清单 · 订单详情抽屉：商品在哪个运单、金额、日期。 */
import { createElement as h } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParcelsView } from "../shared/domain/parcels.ts";
import { OrderDrawer } from "../src/components/OrderDrawer.tsx";
import { itemParcels, money, orderDay, placeOf } from "../src/lib/orderDrawer.ts";
import { parcelsKey } from "../src/lib/parcelsApi.ts";
import type { Shipment } from "../src/types.ts";

type P = [id: string, stage: string, put: Record<string, number>];
const view = (parcels: P[], more: Partial<ParcelsView> = {}): ParcelsView => ({
  orderId: "o", rowVersion: 1, amount: null, currency: null, waiting: 0,
  items: [["i1", "Fitbit 手环", 1], ["i2", "手环替换表带", 2], ["i3", "取消的一行", 1]].map(([id, name, quantity]) => ({ id: id as string, name: name as string, quantity: quantity as number, unitPrice: null, cancelled: id === "i3" })),
  parcels: parcels.map(([id, stage, put]) => ({ id, stage, trackingNo: `DEMO-${id}`, carrier: null, boxed: false, items: Object.entries(put).map(([itemId, quantity]) => ({ itemId, quantity })) })),
  ...more,
});
const said = (v: ParcelsView, id: string) => {
  const { where, left } = itemParcels(v).get(id)!;
  return [where.map((w) => `${w.trackingNo} ×${w.quantity}`).join("、"), left];
};

describe("itemParcels：和运单详情「包裹和商品」说同一句话", () => {
  it("写在哪几个包裹里、各几件；没选完的说还剩几件", () => {
    const v = view([["p1", "in_transit", { i1: 1, i2: 1 }], ["p2", "in_transit", {}]]);
    expect(said(v, "i1")).toEqual(["DEMO-p1 ×1", 0]);
    expect(said(v, "i2")).toEqual(["DEMO-p1 ×1", 1]);
    expect(said(v, "i3")).toEqual(["", 0]);
  });
  it("取消了的包裹不算，里面的货等于还没选；整单取消的照原来分的写，不再问", () => {
    const parcels: P[] = [["p1", "in_transit", { i1: 1 }], ["p2", "cancelled", { i2: 2 }]];
    expect(said(view(parcels), "i2")).toEqual(["", 2]);
    expect(said(view(parcels, { cancelled: true }), "i2")).toEqual(["DEMO-p2 ×2", 0]);
  });
  it("还没有包裹的单，不叫人去选", () => expect(said(view([]), "i2")).toEqual(["", 0]));
  it("同名的两行那边并成了一样，两行说的一样", () => {
    const v = view([["p1", "in_transit", { i1: 1 }]]);
    const places = itemParcels(v);
    expect(placeOf(v, places, { id: "x", name: "fitbit  手环", quantity: 1 })).toBe(places.get("i1"));
    expect(placeOf(v, places, { id: "x", name: "别的", quantity: 1 })).toBeUndefined();
  });
});

describe("抽屉画面：两个包裹取消了一个（v3.18.7）", () => {
  const draw = (boxes: ParcelsView | null) => {
    const client = new QueryClient();
    client.setQueryData(["order-detail", "o"], {
      id: "o", orderNo: "DEMO-1", platform: "其他", status: "运输中", rowVersion: 1,
      items: [{ id: "i2", name: "手环替换表带", quantity: 2, cancelled: false }],
      packages: [{ id: "p1", trackingNo: "DEMO-p1", stage: "in_transit" }, { id: "p2", trackingNo: "DEMO-p2", stage: "cancelled" }],
    });
    if (boxes) client.setQueryData(parcelsKey("o"), boxes);
    const shipment = { id: "s", pageId: "s", serverOrderId: "o", name: "表带" } as unknown as Shipment;
    const html = renderToStaticMarkup(h(QueryClientProvider, { client }, h(OrderDrawer, { shipment, shipments: [], onClose: () => {}, onOpenShipment: () => {} })));
    return html.slice(html.indexOf("订单商品")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  };
  it("写在剩下的那个里，不叫人去选；只选了一部分的写还有几件", () => {
    const all = draw(view([["p1", "in_transit", { i1: 1, i2: 2 }], ["p2", "cancelled", {}]]));
    expect(all).toContain("所在运单 DEMO-p1");
    expect(all).not.toContain("没选");
    expect(all).not.toContain("DEMO-p1 ×");
    const some = draw(view([["p1", "in_transit", { i2: 1 }], ["p2", "cancelled", { i2: 1 }]]));
    expect(some).toContain("还有 1 件没选在哪个包裹");
    expect(some).toContain("DEMO-p1 ×1");
    expect(draw(view([["p1", "in_transit", {}], ["p2", "in_transit", {}]]))).toContain("还没选在哪个包裹");
  });
  it("还没读到、没读成：不乱说", () => expect(draw(null)).not.toMatch(/所在运单|没选/));
});

describe("money / orderDay", () => {
  it("formats amounts and Shanghai days", () => {
    expect(money("18", "usd")).toBe("USD 18.00");
    expect(money("12.5", null)).toBe("12.50");
    expect(money("11000.0000", "JPY")).toBe("JPY 11,000");
    expect(money("1234.5", "usd")).toBe("USD 1,234.50");
    expect(money(null, "USD")).toBe("");
    expect(money("x", "USD")).toBe("");
    expect(orderDay("2026-11-27T17:00:00Z")).toBe("2026-11-28");
    expect(orderDay(null)).toBe("");
    expect(orderDay("bad")).toBe("");
  });
});
