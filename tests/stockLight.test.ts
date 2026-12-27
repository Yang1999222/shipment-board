/** 库存总表、手机卡片的状态灯（需求 §2.2.1）：灯在物流的字前面，停更时整个标签是红的。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StockPackage, StockUnitView } from "../shared/contracts/stock.ts";
import { StockTable } from "../src/components/stock/StockTable.tsx";
import { stockLatest, stockLight } from "../src/lib/stockLight.ts";

const HOUR = 3_600_000;
const NOW = Date.now();
const box = (over: Partial<StockPackage> & { ago?: number } = {}): StockPackage => {
  const { ago = 5, ...rest } = over;
  return { id: "p1", carrier: "DemoExpress", stage: "in_transit", trackingNo: "DEMO0001", latest: "运输中", lastEventAt: new Date(NOW - ago * HOUR).toISOString(), trackingSince: null, ...rest };
};
const unit = (packages: StockPackage[], over: Partial<StockUnitView> = {}) =>
  ({
    id: "u1", orderId: "o1", orderNo: "DEMO-1", platform: "demo", name: "DEMO 杯子", seq: 1, of: 1, orderedDay: "2026-12-20", thumb: null, brand: null, category: null,
    place: "transit", saleState: "unlisted", status: "transit", needsCheck: false, surplus: false, old: false, route: "direct", forwarder: null,
    packageId: packages.length === 1 ? packages[0]!.id : null, carrier: null, trackingNo: null, stage: null, latestSummary: packages.length === 1 ? packages[0]!.latest : null, packages,
    dates: [], receivedAt: null, sku: null, listingId: null, listPrice: null, channelIds: [], listedAt: null, listedDays: null, unsoldLimit: 30, unsold: false, sale: null, paid: null, cost: null, profit: null, rowVersion: 1,
    ...over,
  }) as StockUnitView;

describe("库存的灯", () => {
  it("在包裹里的照那个包裹；过了 48 小时变红，不用重新读数据", () => {
    const u = unit([box({ ago: 47.5 })]);
    expect(stockLight(u, NOW)).toMatchObject({ color: "blue", text: "国际运输" });
    expect(stockLight(u, NOW + HOUR)).toMatchObject({ color: "red", text: "国际运输 · 停更 48 小时" });
  });

  it("没分到包裹的按最急的亮；没有包裹的等着；没有包裹、已经签收的是绿的", () => {
    const two = unit([box({ stage: "delivered" }), box({ id: "p2", latest: "清关中" })]);
    expect(stockLight(two, NOW)).toMatchObject({ color: "yellow", text: "清关中 · 1/2 已签收" });
    expect(stockLatest(two)).toBe("单里有 2 个包裹，还没选在哪个");
    expect(stockLight(unit([]), NOW)).toMatchObject({ color: "gray", text: "待入仓", title: "还没有包裹" });
    expect(stockLatest(unit([]))).toBe("还没有包裹");
    expect(stockLight(unit([], { place: "inhand" }), NOW)).toMatchObject({ color: "green", text: "已签收" });
  });

  it("包裹都签收了、这件没选在哪个里面：不写已签收；已经在手的照旧", () => {
    const left = unit([box({ stage: "delivered" })], { packageId: null });
    expect(stockLight(left, NOW)).toMatchObject({ color: "gray", text: "没选包裹" });
    expect(stockLight({ ...left, place: "inhand" }, NOW)).toMatchObject({ color: "green", text: "已签收" });
    expect(stockLight(unit([box({ stage: "delivered" })]), NOW)).toMatchObject({ color: "green", text: "已签收" });
  });

  it("有包裹没轨迹：空心，写明还没有轨迹", () => {
    const u = unit([box({ latest: null, lastEventAt: null })]);
    expect(stockLight(u, NOW).color).toBe("none");
    expect(stockLatest(u)).toBe("还没有轨迹");
  });

  it("表格里灯在字前面，下面一行是最新轨迹；停更的标签是红的", () => {
    const html = renderToStaticMarkup(createElement(StockTable, { units: [unit([box({ ago: 72, latest: "到达 DEMO 转运中心" })])], caption: "库存", onOpen: () => {}, onStep: () => {} }));
    expect(html).toMatch(/<td class="trade-latest"><span class="pk-state"><span class="pk-light" data-light="red"[^>]*><\/span><span class="trade-chip" data-tone="danger">国际运输 · 停更 72 小时<\/span><\/span><small[^>]*>到达 DEMO 转运中心<\/small>/);
  });
});
