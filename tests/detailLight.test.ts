/** R1.10 运单详情的状态灯：放哪儿、写什么（v3 文档 §2.2.1）。数据是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { packageLight } from "../shared/domain/packageLight.ts";
import { DetailStitchBody } from "../src/components/DetailStitchBody.tsx";
import { DetailTimeOverview } from "../src/components/DetailTimeOverview.tsx";
import type { MoreMenuItem } from "../src/components/MoreMenu.tsx";
import { ShipmentDetailPage } from "../src/components/ShipmentDetailPage.tsx";
import { legState, nowNote, splitDetail, timelineLight, withNewestRow } from "../src/lib/detailLight.ts";
import { groupTimeline } from "../src/lib/detailTimes.ts";
import { shipmentLight } from "../src/lib/shipmentLight.ts";
import type { Shipment } from "../src/types.ts";

const menu = vi.hoisted(() => ({ items: [] as MoreMenuItem[] }));
vi.mock("../src/components/MoreMenu.tsx", () => ({
  MoreMenu: ({ items }: { items: MoreMenuItem[] }) => {
    menu.items = items;
    return null;
  },
}));

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-25T04:00:00Z"); // 北京时间 12:00
const ago = (hours: number, now = NOW) => new Date(now - hours * HOUR).toISOString();

const card = (over: Partial<Shipment> = {}): Shipment =>
  ({
    id: "o1:p1",
    pageId: "server-o1-p1",
    name: "样例水杯",
    item: "样例水杯",
    platform: "样例平台",
    orderId: "DEMO-ORDER-1",
    carrier: "样例快递",
    trackingNo: "DEMO-JP-0001",
    status: "运输中",
    tone: "info",
    filterTag: "active",
    pct: 40,
    latest: "离开转运中心",
    packageLatest: "离开转运中心",
    eventAt: ago(5),
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    notionUrl: "",
    steps: [],
    source: "server",
    serverOrderId: "o1",
    serverPackageId: "p1",
    packageStage: "in_transit",
    ...over,
  }) as Shipment;

const render = (el: ReactElement) => renderToStaticMarkup(h(QueryClientProvider, { client: new QueryClient() }, el));

function body(s: Shipment, over: Partial<ComponentProps<typeof DetailStitchBody>> = {}) {
  const html = render(h(DetailStitchBody, { shipment: s, light: shipmentLight(s, NOW), nowMs: NOW, events: [], orderEvents: [], loading: false, ...over }));
  const from = html.indexOf('aria-labelledby="detail-tl-h"');
  return { timeline: html.slice(from, html.indexOf("</section>", from)), legs: html.slice(html.indexOf('aria-labelledby="detail-legs-h"')) };
}
const lights = (html: string) => [...html.matchAll(/class="pk-light" data-light="(\w+)"/g)].map((m) => m[1]);

describe("时间线：灯挂在哪条上", () => {
  const rows = (hours: number[], latest?: number) =>
    groupTimeline(hours.map((x) => ({ key: `k${x}`, title: "t", occurredAt: ago(x), place: null, raw: null, latest: x === latest })), NOW).flatMap((d) => d.rows);

  it("服务端标的那条，不管它排第几；没标的不挂", () => {
    expect(timelineLight(rows([5, 30], 5), null)).toEqual({ latest: "k5", lit: "k5" });
    expect(timelineLight(rows([-50, 2, 30], 30), null)).toEqual({ latest: "k30", lit: "k30" });
    expect(timelineLight(rows([-50, 2]), null)).toEqual({ latest: null, lit: null });
    expect(timelineLight([], null)).toEqual({ latest: null, lit: null });
  });

  it("新单号还没查到，最新那条还是上一个单号的：不挂，放顶上", () => {
    expect(timelineLight(rows([20, 40], 20), ago(10))).toEqual({ latest: "k20", lit: null });
    expect(timelineLight(rows([5, 40], 5), ago(10)).lit).toBe("k5");
  });

  it("以后的时间写「2 天后」，不写「刚刚」", () => {
    expect(rows([-50, -3, 2]).map((r) => [r.future, r.relative])).toEqual([
      [true, "2 天后"],
      [true, "3 小时后"],
      [false, "2 小时前"],
    ]);
  });
});

describe("「现在」那一行的字", () => {
  const note = (over: Partial<Shipment>) => nowNote(card(over), shipmentLight(card(over), NOW), NOW);
  it("说清为什么没有最新轨迹", () => {
    expect(note({ eventAt: "" })).toBe("单号 DEMO-JP-0001，还没查到轨迹");
    expect(note({ eventAt: "", trackingNo: "" })).toBe("还没填单号，没有轨迹");
    expect(note({ eventAt: "", packageStage: "delivered" })).toBe("单号 DEMO-JP-0001，没有轨迹");
    expect(note({ eventAt: ago(40), trackingSince: ago(15) })).toBe("新单号 DEMO-JP-0001，昨天 21:00 换的，还没查到轨迹");
    expect(note({ eventAt: ago(90), trackingSince: ago(64) })).toBe("新单号 DEMO-JP-0001，12-22 20:00 换的，还没查到轨迹");
    expect(note({ eventAt: ago(90), trackingSince: ago(2) })).toContain("今天 10:00 换的");
  });
});

describe("时间线画出来", () => {
  const events = [
    { occurredAt: ago(-50), summary: "预计派送" },
    { occurredAt: ago(5), summary: "离开转运中心", latest: true },
    { occurredAt: ago(30), summary: "到达转运中心" },
  ];

  it("只有最新那条是灯，更早的灰点，以后的空心点", () => {
    const { timeline } = body(card(), { events });
    expect(lights(timeline)).toEqual(["blue"]);
    expect(timeline.match(/detail-tl-old/g)).toHaveLength(2);
    expect(timeline.match(/data-future="true"/g)).toHaveLength(1);
    expect(timeline).not.toContain("detail-tl-now");
    // 「最新」跟着灯，不在以后的那条上
    expect(timeline).toMatch(/离开转运中心<\/strong><\/div><span class="detail-tl-new">最新/);
    expect(timeline).toContain("2 天后");
  });

  it("上一个单号有更晚的：灯和「最新」都在现在这个单号那条上", () => {
    const { timeline } = body(card(), { events: [{ occurredAt: ago(2), summary: "旧单号：派送中" }, { occurredAt: ago(5), summary: "新单号：已揽收", latest: true }] });
    expect(lights(timeline)).toEqual(["blue"]);
    expect(timeline).toMatch(/新单号：已揽收<\/strong><\/div><span class="detail-tl-new">最新/);
    expect(timeline.match(/detail-tl-old/g)).toHaveLength(1);
  });

  it("停更：红灯，上面写多久没有新轨迹", () => {
    const { timeline } = body(card({ eventAt: ago(72) }), { events: [{ occurredAt: ago(72), summary: "进口清关处理中", latest: true }] });
    expect(lights(timeline)).toEqual(["red"]);
    expect(timeline).toContain("距今已 72 小时无新轨迹");
  });

  it("换了新单号：灯在顶上，旧单号的那几条不标「最新」", () => {
    const { timeline } = body(card({ eventAt: ago(30), trackingSince: ago(15) }), { events: [{ occurredAt: ago(30), summary: "转运仓已发出", latest: true }] });
    expect(timeline).toContain("detail-tl-now");
    expect(lights(timeline)).toEqual(["none"]);
    expect(timeline).not.toContain("最新</span>");
  });

  it("包裹没轨迹：订单的记录单独列，不当成包裹的", () => {
    const s = card({ eventAt: "" });
    const order = [{ occurredAt: ago(3), summary: "订单已确认" }];
    const detail = { id: "o1", timeline: order, packageEvents: [{ packageId: "p1", events: [] }, { packageId: "p2", events: [{ occurredAt: ago(1), summary: "另一个包裹的" }] }] };
    const split = splitDetail(s, detail);
    expect(split.events).toEqual([]);
    expect(split.orderEvents).toEqual(order);
    expect(split.display.latest).toBe(s.latest);
    expect(split.display.steps).toEqual(s.steps);

    const { timeline } = body(split.display, { events: split.events, orderEvents: split.orderEvents });
    expect(lights(timeline)).toEqual(["none"]);
    expect(timeline).toContain("还没查到轨迹");
    expect(timeline).toContain("共 0 条轨迹");
    expect(timeline).not.toContain("最新</span>");
    expect(timeline.indexOf("订单的记录（不是这个包裹的轨迹）")).toBeLessThan(timeline.indexOf("订单已确认"));

    const own = splitDetail(s, { ...detail, packageEvents: [{ packageId: "p1", events: [{ occurredAt: ago(2), summary: "已揽收", latest: true }] }] });
    expect(own.events).toHaveLength(1);
    expect(own.orderEvents).toEqual([]);
    expect(own.display.latest).toBe("已揽收");
  });

  it("还在读的时候不说没查到", () => {
    expect(body(card(), { loading: true }).timeline).toContain("正在读取轨迹…");
  });
});

describe("运输段", () => {
  const pkg = (over = {}) => packageLight({ stage: "in_transit", trackingNo: "DEMO1", latest: "进口清关处理中", lastEventAt: ago(72), ...over }, NOW);
  const look = (stage: string, last: boolean, light = pkg()) => {
    const st = legState(stage, last, light);
    return [st.light.color, st.text, st.stale];
  };
  it("最后一段跟包裹一样，前面走完的绿、取消的空心", () => {
    expect(look("in_transit", true)).toEqual(["red", "清关中 · 停更 72 小时", true]);
    expect(look("in_transit", false)).toEqual(["green", "已交接", false]);
    expect(look("delivered", false)).toEqual(["green", "已签收", false]);
    expect(look("cancelled", false)).toEqual(["none", "已取消", false]);
  });
  it("走完的到仓段写「已交接」，还在仓里的才写「已入仓」", () => {
    expect(look("at_warehouse", false)).toEqual(["green", "已交接", false]);
    expect(look("at_warehouse", true, pkg({ stage: "at_warehouse" }))).toEqual(["purple", "已入仓", false]);
  });
  it("标签里没有 ⏱ ✓，没读到运输段时用包裹自己的轨迹", () => {
    const { legs } = body(card({ packageLatest: "", latest: "订单已确认" }));
    expect(legs).not.toMatch(/[⏱✓]/);
    expect(legs).not.toContain("订单已确认");
  });
});

describe("时间概览：最后轨迹", () => {
  const cell = (over: Partial<Shipment>) => {
    const html = render(h(DetailTimeOverview, { shipment: card(over), firstEventAt: null, nowMs: NOW }));
    return html.match(/data-cell="last"[^>]*>.*?<\/dd>/)![0];
  };
  it("停更变红，不变琥珀；已入仓的、没单号的不算停更", () => {
    expect(cell({ eventAt: ago(72) })).toContain('data-tone="red"');
    expect(cell({ eventAt: ago(72) })).toContain("停更 72 小时");
    expect(cell({ eventAt: ago(47) })).not.toContain("data-tone");
    expect(cell({ eventAt: ago(200), packageStage: "at_warehouse" })).not.toContain("data-tone");
    expect(cell({ eventAt: ago(200), trackingNo: "" })).not.toContain("data-tone");
    expect(cell({ eventAt: ago(200), trackingSince: ago(10) })).not.toContain("data-tone");
  });
});

describe("标题和菜单", () => {
  // 页面用的是真的「现在」
  const now = Date.now();
  const page = (s: Shipment, siblings: Shipment[] = []) =>
    render(h(ShipmentDetailPage, { shipment: s, siblingPackages: siblings, onBack: () => {}, onSelectSibling: () => {}, receive: { onReceived: () => {} }, onUndoReceived: () => {} }));
  const signs = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*签收)<\/button>/g)].map((m) => m[1]);

  it("灯和「阶段 · 停更」是一个标签", () => {
    const html = page(card({ eventAt: ago(72, now), packageLatest: "进口清关处理中" }));
    expect(html).toMatch(/data-light="red"[^>]*><\/span><span class="detail-stitch-stage-pill" data-stale="true">清关中 · 停更 72 小时</);
    expect(html).not.toContain("home-kanban-stale-badge");
  });

  it("「已签收」直接放在外面，不藏在「⋯」里；订单「部分签收」时，没签收的包裹照样能点", () => {
    expect(signs(page(card({ status: "部分签收", eventAt: ago(5, now) })))).toEqual(["已签收"]);
    expect(menu.items.some((i) => i.label.includes("签收"))).toBe(false);
  });

  it("自己标的、到了自提点自动算的能「撤销签收」；快递签收的没有", () => {
    const signed = { status: "部分签收", packageStage: "delivered", eventAt: ago(5, now) } as const;
    expect(signs(page(card({ ...signed, doneByHand: true })))).toEqual(["撤销签收"]);
    expect(signs(page(card(signed)))).toEqual([]);
  });

  it("同订单包裹：每行自己的灯和阶段，不写订单状态", () => {
    const a = card({ status: "部分签收", eventAt: ago(5, now) });
    const b = card({ id: "o1:p2", pageId: "server-o1-p2", serverPackageId: "p2", trackingNo: "DEMO-JP-0002", status: "部分签收", packageStage: "delivered" });
    const html = page(a, [a, b]);
    const bar = html.slice(html.indexOf("detail-sibling-list"), html.indexOf("detail-tags"));
    expect(lights(bar)).toEqual(["blue", "green"]);
    expect(bar).toContain("国际运输");
    expect(bar).toContain("已签收");
    expect(bar).not.toContain("部分签收");
  });
});

describe("v3.18.1 单改承运商，详情页跟着变", () => {
  const old = card({ carrier: "顺丰国际 · DEMO-JP-0001", carrierName: "顺丰国际", tagIds: ["t1"], categoryId: "c1", eta: "1/2", etaAt: "warehouse" });
  const loaded = splitDetail(old, { id: "o1", rowVersion: 3, notes: "详情里的备注", packageEvents: [] } as never).display;

  it("清单那一行有的照新的，详情里读到的留着", () => {
    const row = card({ carrier: "DPD 中国 · DEMO-JP-0001", carrierName: "DPD 中国", tagIds: ["t2"], categoryId: null, eta: "1/5" });
    const now = withNewestRow(loaded, row)!;
    expect(now).toMatchObject({ carrier: "DPD 中国 · DEMO-JP-0001", carrierName: "DPD 中国", tagIds: ["t2"], categoryId: null, eta: "1/5", note: "详情里的备注", rowVersion: 3 });
    expect(now.etaAt).toBeUndefined();
    expect(loaded.carrierName).toBe("顺丰国际");
  });

  it("换到另一单、新的还没读到时，不混着写", () => {
    expect(withNewestRow(loaded, card({ pageId: "server-o2-p9", carrierName: "DHL" }))).toBe(loaded);
    expect(withNewestRow(null, old)).toBeNull();
    expect(withNewestRow(loaded, null)).toBe(loaded);
  });
});
