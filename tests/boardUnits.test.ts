import { describe, expect, it } from "vitest";
import {
  countBoardUnits,
  formatBoardUnitHint,
} from "../src/lib/boardUnits.ts";
import type { Shipment } from "../src/types.ts";

function card(partial: Partial<Shipment> & Pick<Shipment, "id">): Shipment {
  return {
    pageId: partial.pageId || partial.id,
    notionUrl: "",
    name: "x",
    item: "x",
    platform: "Amazon.co.jp",
    orderId: "",
    carrier: "",
    trackingNo: "",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 50,
    latest: "",
    eventAt: "",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
    source: "server",
    ...partial,
  };
}

describe("boardUnits", () => {
  it("counts package cards and distinct orders", () => {
    const units = countBoardUnits([
      card({ id: "a", serverOrderId: "ord-1" }),
      card({ id: "b", serverOrderId: "ord-1" }),
      card({ id: "c", serverOrderId: "ord-2" }),
    ]);
    expect(units).toEqual({ packageCards: 3, orderCount: 2 });
    expect(formatBoardUnitHint(units)).toBe("3 运单卡 · 2 单");
  });

  it("collapses to 票 when one-to-one", () => {
    const units = countBoardUnits([
      card({ id: "a", serverOrderId: "ord-1" }),
      card({ id: "b", serverOrderId: "ord-2" }),
    ]);
    expect(formatBoardUnitHint(units)).toBe("2 票");
  });
});
