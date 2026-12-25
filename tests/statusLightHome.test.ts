/** 包裹状态灯放在哪儿（§2.2.1）：首页在途流转看板、清单、最近更新、待办的关联包裹。 */
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeFlowBoard } from "../src/components/HomeFlowBoard.tsx";
import { LedgerTable } from "../src/components/LedgerTable.tsx";
import { RecentUpdates } from "../src/components/RecentUpdates.tsx";
import { TodayTasks } from "../src/components/TodayTasks.tsx";
import { LEDGER_COLUMNS } from "../src/lib/ledgerTable.ts";
import { pickRecentUpdates } from "../src/lib/recentUpdates.ts";
import type { ApiTask } from "../src/lib/tasksApi.ts";
import type { Shipment } from "../src/types.ts";

const NOW = Date.parse("2026-12-15T02:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

const ship = (id: string, p: Partial<Shipment> = {}): Shipment =>
  ({
    id, pageId: id, notionUrl: "", name: `DEMO ${id}`, item: `DEMO ${id}`, platform: "Amazon.co.jp", orderId: "", carrier: "Demo",
    trackingNo: `DEMO-${id}`, status: "运输中", tone: "accent", filterTag: "active", pct: 50, latest: "离开转运中心", packageLatest: "离开转运中心",
    eventAt: ago(2), eta: "", amount: "", orderedAt: "", note: "", mailUrl: "", steps: [], source: "server", serverPackageId: `p-${id}`, packageStage: "in_transit", ...p,
  }) as Shipment;

const moving = ship("路上");
const stale = ship("停更", { packageLatest: "进口清关处理中", latest: "进口清关处理中", eventAt: ago(72) });
const pickup = ship("待取", { packageStage: "awaiting_pickup", status: "待取件" });
const noPackage = ship("没包裹", { serverPackageId: undefined, trackingNo: "", packageStage: "pending_ship", status: "待发货", packageLatest: "", eventAt: "" });

const html = (el: ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, el));
/** 从商品名往前找，最近的那盏灯是什么颜色、什么字 */
function lightBefore(page: string, name: string) {
  const at = page.indexOf(`>${name}<`);
  expect(at, `页面上没有 ${name}`).toBeGreaterThan(-1);
  const tag = page.slice(0, at).match(/<span[^>]*data-light="[^"]*"[^>]*>/g)?.at(-1) ?? "";
  return [tag.match(/data-light="([^"]*)"/)?.[1], tag.match(/title="([^"]*)"/)?.[1]];
}

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

describe("状态灯放在哪儿", () => {
  it("在途流转看板：每张卡片商品名前面一盏；停更只写停更，待取件写出来；没有代替灯的图标", () => {
    const page = html(createElement(HomeFlowBoard, { shipments: [moving, stale, pickup], counts: {}, onOpenView() {}, onOpenTrackStale() {}, onOpenShipment() {} }));
    expect(lightBefore(page, "DEMO 路上")).toEqual(["blue", "国际运输"]);
    expect(lightBefore(page, "DEMO 停更")).toEqual(["red", "清关中 · 停更 72 小时"]);
    expect(lightBefore(page, "DEMO 待取")).toEqual(["yellow", "待取件"]);
    expect(page.match(/pk-light/g)).toHaveLength(3);
    expect(page).toContain(">停更 72 小时<");
    expect(page).toContain(">待取件<");
    expect(page).not.toMatch(/[◷⚠]|data-tone="amber"/);
  });

  it("清单：灯在商品名前面，「当前阶段」只留字，停更整个标签变红；没有包裹的亮灰灯", () => {
    const page = html(createElement(LedgerTable, { shipments: [moving, stale, noPackage], columns: LEDGER_COLUMNS.map((c) => c.id), caption: "运单清单", onCopy() {} }));
    expect(lightBefore(page, "DEMO 路上")).toEqual(["blue", "国际运输"]);
    expect(lightBefore(page, "DEMO 停更")).toEqual(["red", "清关中 · 停更 72 小时"]);
    expect(lightBefore(page, "DEMO 没包裹")).toEqual(["gray", "还没有包裹"]);
    expect(page.match(/pk-light/g)).toHaveLength(3);
    expect(page).toContain('<span class="stage-chip" data-tone="stale"><span>清关中 ·</span> <span>停更 72 小时</span></span>');
    expect(page).toContain('<span class="stage-chip">待入仓</span>');
  });

  it("最近更新：灯在一行最前面，旁边写包裹自己的状态", () => {
    const page = html(createElement(RecentUpdates, { items: pickRecentUpdates([moving, stale]) }));
    expect(page.match(/recent-event-main"><span class="recent-event-lead"><span class="pk-light"/g)).toHaveLength(2);
    expect(page).toContain('data-stale="true">清关中 · 停更 72 小时</span> · DEMO 停更');
    expect(page).toContain("检测到清关轨迹停更超过 48 小时");
  });

  it("待办：关联包裹最前面一盏，没连上包裹的没有", () => {
    const task = (id: string, objectId: string | null): ApiTask =>
      ({ id, type: "manual", title: `DEMO 事 ${id}`, status: "open", source: "manual", dueAt: null, objectType: objectId ? "package" : null, objectId, createdAt: ago(1) }) as unknown as ApiTask;
    const page = html(createElement(TodayTasks, { tasks: [task("a", stale.serverPackageId!), task("b", null)], reviewItems: [], shipments: [stale], apiOnline: true, onChanged() {} } as never));
    expect(page.match(/pk-light/g)).toHaveLength(1);
    expect(page).toContain('<span class="nt-pkg"><span class="pk-light" data-light="red"');
  });
});
