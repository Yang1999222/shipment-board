import { describe, expect, it } from "vitest";
import { STALE_WATCH_MS, withStaleWatch } from "../src/lib/staleWatch.ts";
import type { Shipment } from "../src/types.ts";

function row(partial: Partial<Shipment> & Pick<Shipment, "id" | "eventAt">): Shipment {
  return {
    pageId: partial.id,
    notionUrl: "",
    name: partial.id,
    item: partial.id,
    platform: "Amazon.co.jp",
    orderId: "",
    carrier: "ECMS",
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

describe("withStaleWatch", () => {
  const now = Date.parse("2026-11-30T12:00:00.000Z");

  it("promotes old active packages to watch", () => {
    const oldIso = new Date(now - STALE_WATCH_MS - 60_000).toISOString();
    const [got] = withStaleWatch([row({ id: "old", eventAt: oldIso })], now);
    expect(got?.filterTag).toBe("watch");
    // 停更多久写在状态灯的标签上，不加在最新动态后面
    expect(got?.latest).toBe(row({ id: "old", eventAt: oldIso }).latest);
  });

  it("leaves recent and done packages alone", () => {
    const recent = new Date(now - 60_000).toISOString();
    const rows = withStaleWatch(
      [
        row({ id: "fresh", eventAt: recent }),
        row({
          id: "done",
          eventAt: new Date(now - STALE_WATCH_MS * 2).toISOString(),
          status: "已签收",
          filterTag: "done",
          tone: "success",
        }),
      ],
      now,
    );
    expect(rows[0]?.filterTag).toBe("active");
    expect(rows[1]?.filterTag).toBe("done");
  });

  it("does not escalate warehouse holds solely on quiet track", () => {
    const oldIso = new Date(now - STALE_WATCH_MS * 2).toISOString();
    const [got] = withStaleWatch(
      [
        row({
          id: "wh",
          eventAt: oldIso,
          status: "待集运",
          packageStage: "at_warehouse",
          filterTag: "active",
          tone: "warning",
        }),
      ],
      now,
    );
    expect(got?.filterTag).toBe("active");
  });

  it("skips triage when eventAt is empty (no logistics clock yet)", () => {
    const [got] = withStaleWatch([row({ id: "empty", eventAt: "" })], now);
    expect(got?.filterTag).toBe("active");
  });
});
