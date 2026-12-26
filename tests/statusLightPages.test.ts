/** v3.8 状态灯：物流动态检测、合箱、删除确认框、转运仓库里灯的颜色、位置和停更的红。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BoxView } from "../shared/domain/boxes.ts";
import { BoxList } from "../src/components/BoxList.tsx";
import { DeleteShipmentsDialog } from "../src/components/DeleteShipmentsDialog.tsx";
import { TrackWatchBoard } from "../src/components/TrackWatchBoard.tsx";
import { BOXES_KEY } from "../src/lib/boxesApi.ts";
import { trackWatchReportFor } from "../src/lib/trackWatchBoard.ts";
import type { Shipment } from "../src/types.ts";

/** 多留 5 分钟：这一页的钟取整分钟，正好压在整点上会差一小时。 */
const ago = (h: number) => new Date(Date.now() - h * 3_600_000 - 300_000).toISOString();

function ship(id: string, over: Partial<Shipment> = {}): Shipment {
  return {
    id, pageId: id, notionUrl: "", name: `Acme ${id}`, item: `Acme ${id}`, platform: "Amazon.co.jp", orderId: "", carrier: "DHL",
    trackingNo: `TRK-${id}`, status: "运输中", tone: "accent", filterTag: "active", pct: 50, latest: "在途", eta: "", amount: "",
    orderedAt: "", note: "", mailUrl: "", steps: [], eventAt: ago(5), packageStage: "in_transit", serverPackageId: `pk-${id}`, ...over,
  } as Shipment;
}

function render(el: ReactElement, qc = new QueryClient()) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el));
}
/** 每盏灯：颜色 + 有没有读出来的话。 */
const lights = (html: string) =>
  [...html.matchAll(/<span class="pk-light[^>]*>/g)].map((m) => `${/data-light="(\w+)"/.exec(m[0])![1]}${/role="img"/.test(m[0]) ? "*" : ""}`);

describe("物流动态检测", () => {
  const board = (list: Shipment[], kind: "all" | "stale" | "customs" = "all") =>
    render(createElement(TrackWatchBoard, { shipments: list, apiOnline: false, kindFilter: kind, onKindFilterChange: () => {} }));

  it("each row carries the same light twice: a spoken one by the name (phone) and a silent one by the stage (wide)", () => {
    const html = board([ship("a"), ship("b", { eventAt: ago(75) }), ship("c", { latest: "进口清关处理中", packageLatest: "进口清关处理中" })]);
    expect(lights(html)).toEqual(["blue*", "blue", "red*", "red", "yellow*", "yellow"]);
    expect(html.match(/on-phone/g)).toHaveLength(3);
    expect(html.match(/on-wide/g)).toHaveLength(3);
  });

  it("stage and quiet time are one label, red only when stale; the last column is just the time", () => {
    const html = board([ship("a"), ship("b", { eventAt: ago(75), latest: "离港 · 75 小时未更新", packageLatest: "离港" })]);
    expect(html).toContain('<span class="track-watch-stage">国际运输</span>');
    expect(html).toContain('<span class="track-watch-stage" data-stale="true">国际运输 · 停更 75 小时</span>');
    expect(html).toContain('<span class="track-watch-stale-time">75 小时前</span>');
    expect(html).not.toContain("⏱");
    expect(html).toContain('<span class="track-watch-event">离港</span>');
  });

  it("the customs filter lists what the light calls 清关中, stale or not", () => {
    const list = [ship("a"), ship("b", { latest: "海关查验", packageLatest: "海关查验" }), ship("c", { latest: "海关查验", packageLatest: "海关查验", eventAt: ago(80) })];
    const html = board(list, "customs");
    expect(lights(html)).toEqual(["yellow*", "yellow", "red*", "red"]);
    expect(html).toContain("清关中 · 停更 80 小时");
  });

  it("everyone asking within one clock minute gets the same report, the next minute a new one", () => {
    const list = [ship("a", { eventAt: ago(75) })];
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    const first = trackWatchReportFor(list, minute + 59_000);
    expect(trackWatchReportFor(list, minute)).toBe(first);
    expect(trackWatchReportFor(list, minute + 60_000)).not.toBe(first);
  });
});

describe("合箱", () => {
  const box = (over: Partial<BoxView> = {}): BoxView => ({
    id: "bx", status: "shipped", forwarder: "jchere", warehouse: null, carrier: "DHL", trackingNo: "TRK-BOX", note: null,
    createdAt: ago(100), shippedAt: ago(90), costs: [],
    packages: ["a", "b"].map((id) => ({ id: `pk-${id}`, orderId: `o-${id}`, name: `Acme ${id}`, inboundNo: null, stage: "in_transit" })),
    ...over,
  } as BoxView);
  const list = (b: BoxView, shipments: Shipment[]) => {
    const qc = new QueryClient();
    qc.setQueryData(BOXES_KEY, [b]);
    return render(createElement(BoxList, { apiOnline: true, shipments, warehouses: [], onChanged: async () => {}, notify: () => {} } as never), qc);
  };

  it("one light per box, the most urgent package decides, none on the packages inside", () => {
    const html = list(box(), [ship("a"), ship("b", { eventAt: ago(75) })]);
    expect(lights(html)).toEqual(["red"]);
    expect(html).toContain('data-tone="danger">国际运输 · 停更 75 小时');
  });

  it("a box still waiting for its number keeps those words, so the light speaks", () => {
    const html = list(box({ status: "packed", trackingNo: null, shippedAt: null }), [ship("a"), ship("b")]);
    expect(lights(html)).toEqual(["blue*"]);
    expect(html).toContain('data-tone="warn">待填单号');
  });

  it("部分签收：写明签收了几个，颜色和字按还没到的里最急的那个", () => {
    const of = (ids: string[]) => box({ packages: ids.map((id) => ({ id: `pk-${id}`, orderId: `o-${id}`, name: `Acme ${id}`, inboundNo: null, stage: id === "done" ? "delivered" : "in_transit" })) } as Partial<BoxView>);
    // 签收的那票很久没动静，不能把箱子带成停更
    const done = ship("done", { status: "已签收", packageStage: "delivered", latest: "已签收", packageLatest: "已签收", eventAt: ago(300) });
    const customs = ship("c", { latest: "进口清关处理中", packageLatest: "进口清关处理中" });

    const two = list(of(["done", "a"]), [done, ship("a")]);
    expect(lights(two)).toEqual(["blue"]);
    expect(two).toContain('data-tone="ok">国际运输 · 1/2 已签收<');

    const three = list(of(["done", "a", "c"]), [done, ship("a"), customs]);
    expect(lights(three)).toEqual(["yellow"]);
    expect(three).toContain('data-tone="ok">清关中 · 1/3 已签收<');

    const stale = list(of(["done", "c", "b"]), [done, customs, ship("b", { eventAt: ago(75) })]);
    expect(lights(stale)).toEqual(["red"]);
    expect(stale).toContain('data-tone="danger">国际运输 · 停更 75 小时 · 1/3 已签收<');
  });

  it("packages the list does not have fall back to the stage the box knows", () => {
    expect(lights(list(box(), []))).toHaveLength(1);
  });
});

describe("删除确认框", () => {
  it("a silent light in front of every label", () => {
    const html = render(createElement(DeleteShipmentsDialog, { shipments: [ship("a"), ship("b", { eventAt: ago(75) })], onCancel: () => {}, onConfirm: () => {} } as never));
    expect(lights(html)).toEqual(["blue", "red"]);
    expect(html).toContain('data-tone="danger">国际运输 · 停更 75 小时');
  });
});

describe("物流动态检测 · 还没有包裹的订单", () => {
  it("does not land in 清关中 because of the order's own text", () => {
    const order = ship("o", { source: "server", serverPackageId: undefined, serverOrderId: "ord-o", trackingNo: "", latest: "海关查验", packageLatest: undefined });
    const html = render(createElement(TrackWatchBoard, { shipments: [order], apiOnline: false, kindFilter: "customs", onKindFilterChange: () => {} }));
    expect(html).not.toContain("track-watch-stage\"");
  });
});
