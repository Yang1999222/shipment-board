import { describe, expect, it } from "vitest";
import {
  filterByPlatform,
  listPlatforms,
} from "../src/lib/platformFilter.ts";
import type { Shipment } from "../src/types.ts";

function row(platform: string, id = platform): Shipment {
  return {
    id,
    pageId: id,
    notionUrl: "",
    name: id,
    item: id,
    platform,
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
  };
}

describe("platformFilter", () => {
  it("lists unique platforms sorted", () => {
    expect(
      listPlatforms([
        row("Buy&Ship"),
        row("Amazon.co.jp"),
        row("Amazon.co.jp", "dup"),
        row(""),
      ]),
    ).toEqual(["Amazon.co.jp", "Buy&Ship"]);
  });

  it("filters by exact platform", () => {
    const rows = [row("Amazon.co.jp"), row("Buy&Ship")];
    expect(filterByPlatform(rows, "").length).toBe(2);
    expect(filterByPlatform(rows, "Buy&Ship").map((s) => s.id)).toEqual([
      "Buy&Ship",
    ]);
  });
});
