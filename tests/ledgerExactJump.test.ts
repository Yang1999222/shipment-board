/** v2.26.0 清单搜索：单号完全一致的排最前，可以直接打开。 */
import { describe, expect, it } from "vitest";
import type { Shipment } from "../src/types.ts";
import { exactFirst, exactTrackingMatches, filterShipmentsByQuery } from "../src/lib/boardSearch.ts";

const s = (id: string, trackingNo: string, note = ""): Shipment => ({ id, pageId: id, name: "Demo 心率带", trackingNo, note }) as unknown as Shipment;

const list = [
  s("a", "DEMO1013117611", "同单另一件 DEMO1013117618"),
  s("b", "DEMO1013117618"),
  s("c", "demo 1013117618"),
  s("d", "DEMO1013117628"),
];

describe("清单搜索 · 单号完全一致", () => {
  it("finds exact tracking numbers, ignoring case, spaces and dashes", () => {
    expect(exactTrackingMatches(list, "DEMO1013117618").map((x) => x.id)).toEqual(["b", "c"]);
    expect(exactTrackingMatches(list, " demo-1013117618 ").map((x) => x.id)).toEqual(["b", "c"]);
    expect(exactTrackingMatches(list, "17618")).toEqual([]);
    expect(exactTrackingMatches(list, "DEMO1013117600")).toEqual([]);
  });

  it("puts exact matches first and keeps the rest in order", () => {
    const hits = filterShipmentsByQuery(list, "DEMO1013117618");
    expect(hits.map((x) => x.id)).toEqual(["a", "b"]);
    expect(exactFirst(hits, "DEMO1013117618").map((x) => x.id)).toEqual(["b", "a"]);
    expect(exactFirst(list, "Demo")).toBe(list);
  });
});
