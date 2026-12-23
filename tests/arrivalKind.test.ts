/** 页面上的预计日期：到手 / 到仓分开写，过了的写「原定」。 */
import { describe, expect, it } from "vitest";
import { overdueText } from "../shared/domain/arrival.ts";
import { arrivalLabel, withArrivalKind } from "../src/lib/arrivalKind.ts";
import { weekArrivals } from "../src/lib/homeFocus.ts";
import { warehouseText } from "../src/lib/etaApi.ts";
import { etaText } from "../src/lib/transitMapApi.ts";
import type { Shipment } from "../src/types.ts";

const NOW = Date.parse("2026-12-15T04:00:00Z"); // 周二
const ship = (over: Partial<Shipment> = {}) => ({ id: "a", pageId: "a", serverPackageId: "p", eta: "2026-12-16", status: "运输中", filterTag: "active", packageStage: "in_transit", ...over }) as Shipment;
const forwarding = { routes: { p: { route: "forwarding", how: "manual" } } } as const;

describe("预计日期的写法", () => {
  it("直邮写预计，转运写到仓", () => {
    const [direct] = withArrivalKind([ship()], { routes: {} });
    expect(arrivalLabel(direct!, NOW)).toEqual({ day: "2026-12-16", name: "预计送达", text: "预计 12/16", overdue: 0 });
    const [fwd] = withArrivalKind([ship()], forwarding);
    expect(arrivalLabel(fwd!, NOW)).toMatchObject({ name: "预计到仓", text: "到仓 12/16" });
  });

  it("转运的不进「本周预计到达」；手动定过的是到手日期，照进", () => {
    const locked = ship({ fieldLocks: { expectedDeliveryDate: { locked: true } } });
    expect(weekArrivals(withArrivalKind([ship()], forwarding), NOW)).toHaveLength(0);
    expect(weekArrivals(withArrivalKind([locked], forwarding), NOW)).toHaveLength(1);
  });

  it("已经到过仓的，到仓日期不再显示", () => {
    expect(withArrivalKind([ship()], { ...forwarding, warehoused: { p: "2026-12-12" } })[0]!.eta).toBe("");
    expect(withArrivalKind([ship({ packageStage: "at_warehouse" })], forwarding)[0]!.eta).toBe("");
  });

  it("没变的运单还是同一个对象", () => {
    const s = ship();
    expect(withArrivalKind([s], { routes: {} })[0]).toBe(s);
    expect(withArrivalKind([s], forwarding)[0]).toBe(withArrivalKind([s], forwarding)[0]);
  });

  it("过了还没到：写原定和过了几天；签收了的不写", () => {
    expect(arrivalLabel(ship({ eta: "2026-12-10" }), NOW)!.text).toBe("原定 12月10日，已过 5 天");
    expect(arrivalLabel(ship({ eta: "2026-12-10", etaAt: "warehouse" }), NOW)!.text).toBe("到仓原定 12月10日，已过 5 天");
    expect(arrivalLabel(ship({ eta: "2026-12-10", status: "已签收", filterTag: "done", packageStage: "delivered" }), NOW)!.overdue).toBe(0);
    expect(arrivalLabel(ship({ eta: "" }), NOW)).toBeNull();
    expect(overdueText("2026-12-10", 5, true)).toBe("原估 12月10日，已过 5 天");
    expect(etaText({ eta: "2026-12-10", etaFrom: null, etaTo: null }, NOW)).toBe("原定 12月10日，已过 5 天");
    expect(etaText({ eta: "2026-12-10", etaFrom: "2026-12-09", etaTo: "2026-12-11" }, NOW)).toBe("原估 12月10日，已过 5 天");
  });

  it("详情里的到仓一行", () => {
    expect(warehouseText({ day: "2026-12-16", arrived: false }, "2026-12-15")).toMatch(/12 月 16 日到转运仓$/);
    expect(warehouseText({ day: "2026-12-10", arrived: false }, "2026-12-15")).toBe("到转运仓原定 12月10日，已过 5 天");
    expect(warehouseText({ day: null, arrived: true }, "2026-12-15")).toBe("已到转运仓");
  });
});
