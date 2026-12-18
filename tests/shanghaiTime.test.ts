import { describe, expect, it } from "vitest";
import { shanghaiMinute } from "../src/lib/shanghaiTime.ts";

const intl = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const viaIntl = (ms: number) => intl.format(new Date(ms)).replace(/\//g, "-");

describe("shanghaiMinute", () => {
  it("matches Intl Asia/Shanghai for every hour across years, month and day edges", () => {
    const start = Date.UTC(1992, 0, 1);
    const end = Date.UTC(2031, 0, 1);
    // every 7 h 13 min: hits all hours and minutes-of-hour, both sides of midnight
    for (let ms = start; ms < end; ms += (7 * 60 + 13) * 60_000) {
      expect(shanghaiMinute(ms)).toBe(viaIntl(ms));
    }
    expect(shanghaiMinute(Date.UTC(2026, 11, 31, 16, 0))).toBe("2027-01-01 00:00");
    expect(shanghaiMinute(Date.UTC(2028, 1, 28, 16, 5))).toBe("2028-02-29 00:05");
  });

  it("returns empty text for unusable times", () => {
    expect(shanghaiMinute(Number.NaN)).toBe("");
    expect(shanghaiMinute(Number.POSITIVE_INFINITY)).toBe("");
    expect(shanghaiMinute(8.64e15)).toBe("");
    expect(shanghaiMinute(Date.UTC(10000, 0, 1))).toBe("");
  });
});

import { afterEach, vi } from "vitest";
import { calendarIndexFor } from "../src/lib/calendarItems.ts";
import { homeColumnForShipment } from "../src/lib/homePipeline.ts";
import type { Shipment } from "../src/types.ts";

describe("v2.6.1 remembered derivations", () => {
  afterEach(() => vi.useRealTimers());

  it("calendar index is reused for the same data and rebuilt when data or time moves on", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 10, 2));
    const input = { shipments: [], tasks: [], reviewItems: [], orders: [] };
    const a = calendarIndexFor(input);
    expect(calendarIndexFor({ ...input })).toBe(a);
    expect(calendarIndexFor({ ...input, tasks: [] })).not.toBe(a);
    const b = calendarIndexFor(input);
    vi.setSystemTime(Date.UTC(2026, 11, 10, 2, 11));
    expect(calendarIndexFor(input)).not.toBe(b);
  });

  it("home column is the same whether asked once or many times", () => {
    const s = { id: "p1", status: "运输中", latest: "到达 JFK 国际货站", item: "Widget" } as unknown as Shipment;
    const first = homeColumnForShipment(s);
    expect(first).toBe("intl_transit");
    expect(homeColumnForShipment(s)).toBe(first);
    expect(homeColumnForShipment({ ...s, packageStage: "customs" } as Shipment)).toBe("customs");
  });
});
