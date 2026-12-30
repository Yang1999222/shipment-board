/** 「已签收」按键（用户 2026-12-29 要的）：哪几处有、说的是哪个包裹、什么时候先问一句。数据是编的。 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardToday, TodoItem } from "../shared/contracts/stock.ts";
import type { BoxView } from "../shared/domain/boxes.ts";
import { BoxList } from "../src/components/BoxList.tsx";
import { HomeFlowBoard } from "../src/components/HomeFlowBoard.tsx";
import { HomeToday } from "../src/components/HomeToday.tsx";
import { LedgerTable } from "../src/components/LedgerTable.tsx";
import { ReceivedButton } from "../src/components/ReceivedButton.tsx";
import { TodoPanel } from "../src/components/stock/TodoPanel.tsx";
import { TrackWatchBoard } from "../src/components/TrackWatchBoard.tsx";
import { BOXES_KEY } from "../src/lib/boxesApi.ts";
import type { ForwardingData } from "../src/lib/forwardingApi.ts";
import { LEDGER_COLUMNS } from "../src/lib/ledgerTable.ts";
import { askFirst, canReceive, notSentHome, parcelName } from "../src/lib/received.ts";
import type { ApiTask } from "../src/lib/tasksApi.ts";
import type { Shipment } from "../src/types.ts";

const none = () => {};
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const ship = (id: string, over: Partial<Shipment> = {}): Shipment =>
  ({
    id, pageId: id, notionUrl: "", name: `DEMO ${id}`, item: `DEMO ${id}`, platform: "Amazon.co.jp", orderId: "", carrier: "Demo Post", trackingNo: `DEMO-${id}`,
    status: "运输中", tone: "accent", filterTag: "active", pct: 50, latest: "航班已起飞", packageLatest: "航班已起飞", eventAt: ago(2), eta: "", amount: "", orderedAt: "",
    note: "", mailUrl: "", steps: [], source: "server", serverOrderId: `o-${id}`, serverPackageId: `p-${id}`, packageStage: "in_transit", packageNo: 1, packageTotal: 1, ...over,
  }) as Shipment;
const arrived = (id: string, over: Partial<Shipment> = {}) => ship(id, { packageStage: "delivered", status: "已签收", filterTag: "done", latest: "手动标记已签收", packageLatest: "手动标记已签收", ...over });
const draw = (el: ReactElement, client = new QueryClient()) => renderToStaticMarkup(h(QueryClientProvider, { client }, el));
const receive = { onReceived: none };
/** 页面上「已签收」按键各说的是哪个包裹 */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*aria-label="已签收：([^"]*)"/g)].map((m) => m[1]);

beforeEach(() => void vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "wuliu-home-flow-open-v1" ? "1" : null), setItem: none }));
afterEach(() => void vi.unstubAllGlobals());

describe("哪些包裹能点", () => {
  it("还没签收的才有；签收了的、取消了的、还没有包裹的单没有", () => {
    expect(canReceive(ship("在路上"))).toBe(true);
    expect(canReceive(ship("部分签收里还没到的", { status: "部分签收" }))).toBe(true);
    expect(canReceive(arrived("到了的"))).toBe(false);
    expect(canReceive(ship("部分签收里到了的", { status: "部分签收", packageStage: "delivered" }))).toBe(false);
    expect(canReceive(ship("取消", { packageStage: "cancelled" }))).toBe(false);
    expect(canReceive(ship("没包裹", { serverPackageId: undefined }))).toBe(false);
    expect(canReceive(ship("不是看板里的", { source: undefined }))).toBe(false);
  });

  it("一单几个包裹的，写明是第几个", () => {
    expect(parcelName(ship("茶壶"))).toBe("DEMO 茶壶");
    expect(parcelName(ship("茶壶", { packageNo: 2, packageTotal: 3 }))).toBe("DEMO 茶壶（第 2 个包裹）");
  });
});

describe("走转运、还没从转运仓发出来的先问一句", () => {
  const info = (over: Partial<ForwardingData> = {}): ForwardingData => ({ forwarders: [], packages: {}, ...over });
  const toHouse = info({ routes: { "p-a": { route: "forwarding", how: "warehouse" } } as unknown as ForwardingData["routes"] });

  it("在转运仓里的问，不管知不知道走哪条路", () => {
    const s = ship("a", { packageStage: "at_warehouse" });
    expect([notSentHome(s, undefined), notSentHome(s, info())]).toEqual([true, true]);
  });

  it("还在去仓库路上的问；直邮的不问", () => {
    expect(notSentHome(ship("a"), toHouse)).toBe(true);
    expect(notSentHome(ship("b"), toHouse)).toBe(false);
    expect(notSentHome(ship("a"), undefined)).toBe(false);
  });

  it("已经从仓里出来的不问：合了箱、到过仓又走了、换过单号、已经在清关或派送", () => {
    const boxed = info({ routes: { "p-a": { route: "forwarding", how: "consolidation" } } as unknown as ForwardingData["routes"] });
    expect(notSentHome(ship("a"), boxed)).toBe(false);
    expect(notSentHome(ship("a"), { ...toHouse, warehoused: { "p-a": "2026-12-20" } })).toBe(false);
    expect(notSentHome(ship("a", { trackingSince: ago(30) }), toHouse)).toBe(false);
    expect(notSentHome(ship("a", { latest: "进口清关处理中", packageLatest: "进口清关处理中" }), toHouse)).toBe(false);
  });

  it("问的话说清是哪个、为什么；几个一起标的说有几个", () => {
    const [a, b] = [ship("a"), ship("b")];
    expect(askFirst([b], toHouse)).toBeNull();
    expect(askFirst([], toHouse)).toBeNull();
    const one = askFirst([a], toHouse)!;
    expect(one).toContain("「DEMO a」走转运");
    expect(one).toContain("转运仓收到的不算");
    expect(one).toMatch(/已经到你手里了吗？$/);
    expect(askFirst([a, b], toHouse)).toMatch(/这 2 个里有 1 个走转运[^]*都已经到你手里了吗？$/);
  });
});

describe("按键", () => {
  const button = (s: Shipment, over = {}) => draw(h(ReceivedButton, { shipment: s, receive: { ...receive, ...over } }));

  it("写着「已签收」，读屏能听出是哪个包裹；鼠标停上去说清转运仓的不算、能撤销", () => {
    const html = button(ship("茶壶", { packageNo: 2, packageTotal: 3 }));
    expect(html).toMatch(/>已签收<\/button>$/);
    expect(buttons(html)).toEqual(["DEMO 茶壶（第 2 个包裹）"]);
    expect(html).toMatch(/title="[^"]*转运仓收到的不算[^"]*这一单有 3 个包裹，只标这一个（第 2 个）[^"]*能撤销"/);
  });

  it("正在标的转圈，不能再点；签收了的、页面没给做法的不出现", () => {
    const busy = button(ship("a"), { busyKeys: new Set(["a"]) });
    expect(busy).toContain("disabled");
    expect(busy).toContain("btn-spinner");
    expect(button(arrived("a"))).toBe("");
    expect(button(ship("a"), { onReceived: undefined })).toBe("");
  });
});

describe("放在哪几处", () => {
  it("主界面的卡片：每张一个，不套在卡片那个大按钮里", () => {
    const html = draw(h(HomeFlowBoard, { shipments: [ship("a"), ship("b")], counts: {}, onOpenView: none, onOpenTrackStale: none, onOpenShipment: none, receive } as never));
    expect(buttons(html).sort()).toEqual(["DEMO a", "DEMO b"]);
    expect(html).not.toMatch(/<button(?:(?!<\/button>)[^])*<button/);
  });

  it("主界面「今天要处理」：停更的、今明到货的有；帮手的页面没给，今明到货还是「已到手」", () => {
    const row = (kind: "stale" | "arriving", id: string): TodoItem => ({ kind, title: `DEMO ${id}`, detail: "", thumb: null, orderId: `o-${id}`, packageId: `p-${id}`, unitId: `u-${id}` });
    const today = (item: TodoItem): BoardToday => ({ ok: true, day: "2026-12-30", todoTotal: 1, oldUnsorted: 0, summary: null, todos: [{ kind: item.kind, total: 1, items: [item] }] });
    const cards = [ship("a"), ship("b")];
    const panel = (item: TodoItem, full = true) =>
      draw(h(TodoPanel, { today: today(item), trade: { act: async () => true } as never, onOpenShipment: none, goStock: none, goSales: none, ...(full ? { parcels: { receive, of: (id: string) => cards.find((s) => s.serverPackageId === id) } } : {}) }));
    expect(buttons(panel(row("stale", "a")))).toEqual(["DEMO a"]);
    expect(buttons(panel(row("arriving", "b")))).toEqual(["DEMO b"]);
    expect(panel(row("arriving", "b"))).not.toContain("已到手");
    expect(buttons(panel(row("stale", "a"), false))).toEqual([]);
    // 帮手的页面没给；给了、可看板上没有这个包裹的，也不能一个按键都没有
    expect(panel(row("arriving", "b"), false)).toContain(">已到手</button>");
    expect(panel(row("arriving", "没有的"))).toContain(">已到手</button>");
  });

  it("清单：没签收的「已签收」，自己标的「撤销」，快递签收的两个都没有", () => {
    const list = [ship("a"), arrived("b", { doneByHand: true }), arrived("c")];
    const html = draw(h(LedgerTable, { shipments: list, columns: LEDGER_COLUMNS.map((c) => c.id), caption: "运单清单", onCopy: none, onComplete: none, onUndoComplete: none }));
    expect(buttons(html)).toEqual(["DEMO a"]);
    expect([...html.matchAll(/data-undo="true"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual(["撤销「已签收」：DEMO b"]);
    expect(html).not.toMatch(/>完成<\/button>/);
  });

  it("物流动态检测：每行一个；没给做法时没有「操作」这一列", () => {
    const board = (over = {}) => draw(h(TrackWatchBoard, { shipments: [ship("a"), ship("b")], apiOnline: false, kindFilter: "all", onKindFilterChange: none, ...over }));
    expect(buttons(board({ receive })).sort()).toEqual(["DEMO a", "DEMO b"]);
    expect(board({ receive })).toContain(">操作</th>");
    expect(board()).not.toContain(">操作</th>");
  });

  it("我的转运的箱子：发出去了的能整箱标，只算还没签收的；待填单号的、没给做法的没有", () => {
    const box = (over: Partial<BoxView> = {}) =>
      ({ id: "bx", status: "shipped", forwarder: "jchere", warehouse: null, carrier: "Demo Post", trackingNo: "DEMO-BOX", note: null, createdAt: ago(100), shippedAt: ago(90), costs: [],
        packages: ["a", "b", "c"].map((id) => ({ id: `p-${id}`, orderId: `o-${id}`, name: `DEMO ${id}`, inboundNo: null, stage: id === "c" ? "delivered" : "in_transit" })), ...over }) as BoxView;
    const list = (b: BoxView, over = {}) => {
      const client = new QueryClient();
      client.setQueryData(BOXES_KEY, [b]);
      return draw(h(BoxList, { apiOnline: true, shipments: [ship("a"), ship("b"), arrived("c")], warehouses: [], onChanged: none, receiveBox: async () => {}, ...over }), client);
    };
    expect(list(box())).toMatch(/title="[^"]*还没签收的 2 个包裹一起标[^"]*"[^>]*>整箱已签收<\/button>/);
    expect(list(box({ status: "packed", trackingNo: null, shippedAt: null }))).not.toContain("整箱已签收");
    expect(list(box(), { receiveBox: undefined })).not.toContain("整箱已签收");
  });
});

describe("到了自提点的「去取件」", () => {
  it("列在主界面的工作待办里，能点开那个包裹", () => {
    const pickup: ApiTask = { id: "t1", type: "pickup", title: "去取件：DEMO 蓝牙音箱", objectType: "package", objectId: "p-a", kind: null, dueAt: null, status: "open", source: "track", sourceRecordId: null, createdAt: ago(3), completedAt: null };
    const other: ApiTask = { ...pickup, id: "t2", type: "manual", title: "DEMO 催转运商", kind: "goods", source: "manual" };
    const html = draw(h(HomeToday, { apiOnline: true, tasks: [pickup, other], shipments: [arrived("a")], receive, notify: none, onOpenView: none, onOpenShipment: none, onOpenUncategorized: none, onOrdersChanged: none, onTasksChanged: none }));
    const work = html.match(/<ul class="home-work">.*?<\/ul>/)![0];
    expect(work).toContain("去取件：DEMO 蓝牙音箱");
    expect(work).toContain('aria-label="看包裹：去取件：DEMO 蓝牙音箱">看包裹</button>');
    expect(work).not.toContain("DEMO 催转运商");
  });
});
