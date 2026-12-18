/** v2.31.0 删除运单 · 最近删除：前端小函数（在途判断、搜索、删除时间、导出轨迹 CSV）。 */
import { describe, expect, it } from "vitest";
import { formatDeletedAt, inTransit, matchTrash, type TrashEntry } from "../src/lib/trashApi.ts";
import { trackCsv, trackFileName } from "../src/lib/exportTrack.ts";
import type { Shipment } from "../src/types.ts";

const ship = (over: Partial<Shipment>) => ({ status: "运输中", packageStage: "in_transit", ...over }) as Shipment;
const entry = (over: Partial<TrashEntry>): TrashEntry => ({
  id: "1",
  orderId: "o",
  packageId: "p",
  title: "Acme 降噪耳机",
  trackingNo: "DEMO-INT-9104",
  platform: "Demo Shop",
  stageBefore: "国内派送",
  orderDeleted: true,
  keepBill: true,
  deletedAt: "2026-12-13T02:24:00.000Z",
  purgeAt: "2027-01-12T02:24:00.000Z",
  daysLeft: 30,
  ...over,
});

describe("删除运单 · 前端", () => {
  it("在途：清关 / 派送算，签收、取消、待发货不算", () => {
    expect(inTransit(ship({ packageStage: "customs" }))).toBe(true);
    expect(inTransit(ship({ packageStage: "delivered", status: "已签收" }))).toBe(false);
    expect(inTransit(ship({ packageStage: "cancelled", status: "已取消" }))).toBe(false);
    expect(inTransit(ship({ packageStage: "pending_ship", status: "待发货" }))).toBe(false);
  });

  it("最近删除搜索：商品名、单号、平台，不分大小写", () => {
    expect(matchTrash(entry({}), "acme")).toBe(true);
    expect(matchTrash(entry({}), "int-9104")).toBe(true);
    expect(matchTrash(entry({}), "demo shop")).toBe(true);
    expect(matchTrash(entry({}), "kindle")).toBe(false);
    expect(matchTrash(entry({}), "  ")).toBe(true);
  });

  it("删除时间：今天 / 昨天带时刻，更早的写月-日（北京时间）", () => {
    const now = Date.parse("2026-12-13T04:00:00.000Z");
    expect(formatDeletedAt("2026-12-13T02:24:00.000Z", now)).toBe("今天 10:24");
    expect(formatDeletedAt("2026-12-12T02:24:00.000Z", now)).toBe("昨天 10:24");
    expect(formatDeletedAt("2026-11-20T02:24:00.000Z", now)).toBe("11-20");
    expect(formatDeletedAt("bad", now)).toBe("—");
  });

  it("导出轨迹：带 BOM、北京时间、引号转义、防公式注入", () => {
    const csv = trackCsv({ name: 'Acme "Pro"', trackingNo: "DEMO-INT-9104", carrier: "Demo Express" }, [
      { occurredAt: "2026-12-13T02:24:00.000Z", summary: "已揽收，发往宁波" },
      { occurredAt: "2026-12-12T00:00:00.000Z", summary: "=HYPERLINK(1)" },
    ]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain('"Acme ""Pro"""');
    expect(csv).toContain('2026-12-13 10:24,"已揽收，发往宁波"'.replace('"已揽收，发往宁波"', "已揽收，发往宁波"));
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(trackFileName("DE 12/34")).toBe("轨迹-DE_12_34.csv");
  });
});
