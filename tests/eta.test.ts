/** v2.19.0 预计送达：日期文字、估算范围、已用天数、手动设定优先于包裹日期。 */
import { describe, expect, it } from "vitest";
import { dayZh, estimateBasis, estimateText, isPastDay, usedRatio, usedText, type EtaEstimate } from "../src/lib/etaApi.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";

const est = (over: Partial<EtaEstimate> = {}): EtaEstimate => ({
  from: "2026-12-13",
  likely: "2026-12-14",
  to: "2026-12-15",
  days: { n: 12, p25: 12, p50: 13, p75: 14 },
  basis: "carrier",
  carrier: "Acme Express",
  ...over,
});

describe("预计送达文字", () => {
  it("writes dates the way the design does, with the year only when it differs", () => {
    expect(dayZh("2026-12-16", 2026)).toBe("12 月 16 日");
    expect(dayZh("2027-01-03", 2026)).toBe("2027 年 1 月 3 日");
    expect(dayZh(null)).toBe("");
  });

  it("gives a range with the likeliest day, or one day when they are the same", () => {
    expect(estimateText(est(), 2026)).toBe("12 月 13 日 – 12 月 15 日，最可能 12 月 14 日");
    expect(estimateText(est({ from: "2026-12-14", to: "2026-12-14" }), 2026)).toBe("12 月 14 日");
  });

  it("says what the estimate is based on", () => {
    expect(estimateBasis(est())).toBe("按 Acme Express 已签收的 12 票");
    expect(estimateBasis(est({ basis: "all", carrier: null, days: { n: 30, p25: 5, p50: 6, p75: 7 } }))).toContain("全部已签收的 30 票");
  });

  it("shows days used against the usual span, capped at a full bar", () => {
    expect(usedText(7, est())).toBe("已用 7 天 / 通常 12–14 天");
    expect(usedText(3, est({ days: { n: 5, p25: 4, p50: 4, p75: 4 } }))).toBe("已用 3 天 / 通常 4 天");
    expect(usedText(3, null)).toBe("已用 3 天");
    expect(usedText(null, est())).toBe("");
    expect(usedRatio(7, est())).toBeCloseTo(0.5);
    expect(usedRatio(40, est())).toBe(1);
    expect(isPastDay("2026-12-10", "2026-12-11")).toBe(true);
    expect(isPastDay("2026-12-11", "2026-12-11")).toBe(false);
  });
});

describe("看板上的预计送达", () => {
  const order = (locked: boolean) =>
    ({
      id: "o1",
      platform: "Demo Shop",
      orderNo: "DEMO-1",
      status: "运输中",
      expectedDeliveryDate: "2026-12-16",
      fieldLocks: locked ? { expectedDeliveryDate: { locked: true } } : {},
      items: [],
      packages: [{ id: "p1", trackingNo: "DEMO-P1", carrier: "Acme", stage: "in_transit", expectedDeliveryDate: "2026-12-12" }],
    }) as unknown as ApiOrder;

  it("uses the parcel's own date unless the order's date was set by hand", () => {
    expect(apiOrderToShipments(order(false))[0]!.eta).toBe("2026-12-12");
    expect(apiOrderToShipments(order(true))[0]!.eta).toBe("2026-12-16");
  });
});
