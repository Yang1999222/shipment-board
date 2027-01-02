import { describe, expect, it } from "vitest";
import {
  etaShort,
  expandAll,
  HOME_COLS_KEY,
  isColumnCollapsed,
  lastTrackLine,
  lastTrackParts,
  readColumnPrefs,
  shanghaiWeek,
  staleShipments,
  weekArrivals,
  writeColumnPrefs,
} from "../src/lib/homeFocus.ts";
import type { Shipment } from "../src/types.ts";

// 2026-12-15 周二 10:00 北京时间
const NOW = Date.parse("2026-12-15T02:00:00Z");

function row(partial: Partial<Shipment> & Pick<Shipment, "id">): Shipment {
  return {
    pageId: partial.id,
    notionUrl: "",
    name: partial.id,
    item: partial.id,
    platform: "Amazon",
    orderId: "",
    carrier: "Demo",
    trackingNo: "DEMO-INT-6083",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 55,
    latest: "在途",
    eventAt: new Date(NOW - 3_600_000).toISOString(),
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

describe("homeFocus", () => {
  it("formats the card time line in Beijing time", () => {
    // 2026-12-11 00:40Z = 12-11 08:40 北京时间，距 NOW 4 天 1 小时多
    expect(lastTrackParts("2026-12-11T00:40:00Z", NOW)).toEqual(["最后轨迹 12-11 08:40", "4 天前"]);
    expect(lastTrackLine("2026-12-15T00:00:00Z", NOW)).toBe("最后轨迹 12-15 08:00 · 2 小时前");
    expect(lastTrackLine("", NOW)).toBe("暂无轨迹时间");
    expect(lastTrackLine("not a date", NOW)).toBe("暂无轨迹时间");
  });

  it("shortens ETA dates", () => {
    expect(etaShort("2026-12-22", NOW)).toBe("12/22");
    expect(etaShort("2026-12-22T00:00:00Z", NOW)).toBe("12/22");
    expect(etaShort("")).toBe("");
    expect(etaShort("下周")).toBe("");
  });

  it("knows this week in Beijing time (Monday first)", () => {
    expect(shanghaiWeek(NOW)).toEqual({ today: "2026-12-15", sunday: "2026-12-20" });
    // 周日晚上 23:30 北京时间还是本周
    expect(shanghaiWeek(Date.parse("2026-12-20T15:30:00Z"))).toEqual({ today: "2026-12-20", sunday: "2026-12-20" });
    // 周一 00:30 北京时间（UTC 还是周日）开始新的一周
    expect(shanghaiWeek(Date.parse("2026-12-20T16:30:00Z"))).toEqual({ today: "2026-12-21", sunday: "2026-12-27" });
  });

  it("lists this week's arrivals in date order, skipping finished and past ones", () => {
    const list = weekArrivals(
      [
        row({ id: "sun", eta: "2026-12-20" }),
        row({ id: "today", eta: "2026-12-15" }),
        row({ id: "past", eta: "2026-12-14" }),
        row({ id: "next-week", eta: "2026-12-21" }),
        row({ id: "done", eta: "2026-12-16", filterTag: "done", status: "已签收" }),
        row({ id: "none" }),
      ],
      NOW,
    );
    expect(list.map((s) => s.id)).toEqual(["today", "sun"]);
  });

  it("puts the longest-stalled shipments first", () => {
    const list = staleShipments(
      [
        row({ id: "fresh" }),
        row({ id: "72h", eventAt: new Date(NOW - 72 * 3_600_000).toISOString() }),
        row({ id: "100h", eventAt: new Date(NOW - 100 * 3_600_000).toISOString() }),
      ],
      NOW,
    );
    expect(list.map((s) => s.id)).toEqual(["100h", "72h"]);
    // 换过单号的从换的那一刻算
    const swapped = row({ id: "换单号 60h", eventAt: new Date(NOW - 200 * 3_600_000).toISOString(), trackingSince: new Date(NOW - 60 * 3_600_000).toISOString() });
    expect(staleShipments([swapped, ...list], NOW).map((s) => s.id)).toEqual(["100h", "72h", "换单号 60h"]);
  });

  it("remembers collapsed columns; empty columns start collapsed", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(readColumnPrefs(storage)).toEqual({});
    expect(isColumnCollapsed("customs", 0, {})).toBe(true);
    expect(isColumnCollapsed("customs", 3, {})).toBe(false);

    writeColumnPrefs({ customs: false, intl_transit: true }, storage);
    const prefs = readColumnPrefs(storage);
    expect(isColumnCollapsed("customs", 0, prefs)).toBe(false);
    expect(isColumnCollapsed("intl_transit", 5, prefs)).toBe(true);

    // 全部展开：每列都记成展开
    const all = expandAll();
    expect(Object.values(all)).toEqual([false, false, false, false, false]);

    // 坏数据当没记
    store.set(HOME_COLS_KEY, "{not json");
    expect(readColumnPrefs(storage)).toEqual({});
    store.set(HOME_COLS_KEY, JSON.stringify({ customs: "yes", bogus: true }));
    expect(readColumnPrefs(storage)).toEqual({});
  });
});
