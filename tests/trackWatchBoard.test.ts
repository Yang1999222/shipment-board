import { describe, expect, it } from "vitest";
import { STALE_WATCH_MS } from "../src/lib/staleWatch.ts";
import {
  buildTrackWatchReport,
  summarizeTrackWatch,
  trackWatchKindLabel,
  trackWatchReportFor,
} from "../src/lib/trackWatchBoard.ts";
import type { Shipment } from "../src/types.ts";

function row(
  partial: Partial<Shipment> & Pick<Shipment, "id" | "eventAt">,
): Shipment {
  return {
    pageId: partial.pageId || partial.id,
    notionUrl: "",
    name: partial.name || partial.id,
    item: partial.id,
    platform: "Amazon.co.jp",
    orderId: "",
    carrier: "ECMS · ESECMJ1",
    trackingNo: "ESECMJ1",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 55,
    latest: "在途",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    ...partial,
  };
}

describe("trackWatchBoard", () => {
  const now = Date.parse("2026-12-04T08:00:00.000Z");

  it("classifies no tracking / no events / stale", () => {
    const oldIso = new Date(now - STALE_WATCH_MS - 86_400_000).toISOString();
    const report = buildTrackWatchReport(
      [
        row({ id: "a", eventAt: "", trackingNo: "" }),
        row({ id: "b", eventAt: "", trackingNo: "ESECMJ-B" }),
        row({ id: "c", eventAt: oldIso, trackingNo: "ESECMJ-C" }),
        row({
          id: "d",
          eventAt: new Date(now - 60_000).toISOString(),
          trackingNo: "ESECMJ-D",
        }),
        row({
          id: "done",
          eventAt: oldIso,
          status: "已签收",
          filterTag: "done",
        }),
      ],
      now,
    );

    expect(report.totalActive).toBe(4);
    expect(report.okCount).toBe(1);
    expect(report.counts.no_tracking).toBe(1);
    expect(report.counts.no_events).toBe(1);
    expect(report.counts.stale).toBe(1);
    expect(report.items.map((i) => i.kind)).toEqual([
      "no_tracking",
      "no_events",
      "stale",
    ]);
    // 日历事项、搜索里写的就是这句，和灯旁边的字一样
    expect(report.items[2]!.reason).toBe("停更 72 小时");
    expect(trackWatchKindLabel("stale")).toBe("轨迹停更");
    expect(trackWatchKindLabel("no_tracking")).toBe("单号待回传");
    expect(summarizeTrackWatch(report)).toMatch(/需关注 3/);
  });

  it("停更 96 小时起按天写", () => {
    const at = (h: number) => row({ id: `s${h}`, eventAt: new Date(now - h * 3_600_000).toISOString(), trackingNo: `DEMO-S${h}` });
    expect(buildTrackWatchReport([at(95), at(96), at(250)], now).items.map((i) => i.reason).sort()).toEqual(["停更 10 天", "停更 4 天", "停更 95 小时"]);
  });

  it("does not mark warehouse holds as stale", () => {
    const oldIso = new Date(now - STALE_WATCH_MS * 2).toISOString();
    const report = buildTrackWatchReport(
      [
        row({
          id: "wh",
          eventAt: oldIso,
          status: "待集运",
          packageStage: "at_warehouse",
        }),
      ],
      now,
    );
    expect(report.counts.stale).toBe(0);
    expect(report.okCount).toBe(1);
    expect(report.items).toHaveLength(0);
  });
});

describe("trackWatchReportFor (同一份运单只算一次)", () => {
  const now = Date.parse("2026-12-09T00:00:00Z");
  const list = [row({ id: "a", eventAt: new Date(now - 5 * 24 * 3600_000).toISOString() })];

  it("returns the same report for the same array within a minute", () => {
    const first = trackWatchReportFor(list, now);
    expect(trackWatchReportFor(list, now + 30_000)).toBe(first);
    expect(first).toEqual(buildTrackWatchReport(list, now));
  });

  it("recomputes after a minute and for a new array", () => {
    const first = trackWatchReportFor(list, now);
    expect(trackWatchReportFor(list, now + 61_000)).not.toBe(first);
    expect(trackWatchReportFor([...list], now)).not.toBe(first);
  });
});
