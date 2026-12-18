import { describe, expect, it } from "vitest";
import {
  countLedgerFilters,
  matchesLedgerFilter,
} from "../src/lib/ledgerFilters.ts";
import type { Shipment } from "../src/types.ts";

function ship(partial: Partial<Shipment> & { id: string }): Shipment {
  return {
    pageId: "p1",
    notionUrl: "",
    name: "n",
    item: "item",
    platform: "",
    orderId: "",
    carrier: "",
    trackingNo: "TN1",
    status: "运输中",
    tone: "neutral",
    filterTag: "active",
    pct: 50,
    latest: "",
    eventAt: "2026-06-01T12:00:00.000Z",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

describe("ledgerFilters Stitch chips", () => {
  const now = Date.parse("2026-06-01T12:00:00.000Z");

  it("清关与派送 matches customs/domestic columns only", () => {
    const customs = ship({
      id: "c",
      packageStage: "customs",
      latest: "进口清关处理中",
      filterTag: "active",
    });
    const domestic = ship({
      id: "d",
      packageStage: "awaiting_pickup",
      status: "待取件",
      latest: "派送中",
      filterTag: "active",
    });
    const intl = ship({
      id: "i",
      packageStage: "in_transit",
      status: "运输中",
      latest: "航班离港",
      filterTag: "active",
    });
    expect(matchesLedgerFilter(customs, "active", now)).toBe(true);
    expect(matchesLedgerFilter(domestic, "active", now)).toBe(true);
    expect(matchesLedgerFilter(intl, "active", now)).toBe(false);
  });

  it("刚核实更新 matches watch / 待核实 / recent event", () => {
    const watch = ship({ id: "w", filterTag: "watch", status: "运输中" });
    const pending = ship({ id: "v", filterTag: "active", status: "待核实" });
    const recent = ship({
      id: "r",
      filterTag: "active",
      eventAt: new Date(now - 60 * 60 * 1000).toISOString(),
    });
    const old = ship({
      id: "o",
      filterTag: "active",
      status: "运输中",
      latest: "在途",
      eventAt: new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(matchesLedgerFilter(watch, "watch", now)).toBe(true);
    expect(matchesLedgerFilter(pending, "watch", now)).toBe(true);
    expect(matchesLedgerFilter(recent, "watch", now)).toBe(true);
    expect(matchesLedgerFilter(old, "watch", now)).toBe(false);
  });

  it("counts stay consistent with matchers", () => {
    const list = [
      ship({ id: "1", packageStage: "customs", filterTag: "active" }),
      ship({ id: "2", filterTag: "done", status: "已签收" }),
      ship({ id: "3", filterTag: "watch", status: "待核实" }),
    ];
    const counts = countLedgerFilters(list, now);
    expect(counts.all).toBe(3);
    expect(counts.done).toBe(1);
    expect(counts.watch).toBeGreaterThanOrEqual(1);
    expect(counts.active).toBe(1);
  });
});
