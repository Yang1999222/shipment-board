/** v2.22.0 运输地图：认地名、投影、前端拼数据。 */
import { describe, expect, it } from "vitest";
import { eventPlace, placeIn } from "../src/domain/places.ts";
import { FULL_VIEW, MAP_H, MAP_W, VIEW_RATIO, arcPath, fitView, layoutLabels, project, zoomView } from "../src/domain/worldMap.ts";
import {
  filterRows,
  groupByPlace,
  joinRows,
  mapMetrics,
  phaseDistribution,
  routeStops,
  unknownRows,
  weekEnd,
  etaText,
  type MapPackage,
  type TransitMapView,
} from "../src/lib/transitMapApi.ts";
import type { Shipment } from "../src/types.ts";

describe("认地名", () => {
  it("prefers a city over a province or country, and the first city in the text", () => {
    expect(placeIn("浙江宁波北仑口岸清关中心")?.key).toBe("ningbo");
    expect(placeIn("到达浙江省")?.key).toBe("zhejiang");
    expect(placeIn("已到达中国")?.key).toBe("cn");
    expect(placeIn("Arrived at Narita, Tokyo")?.key).toBe("narita");
    expect(placeIn("东京 → 上海")?.key).toBe("tokyo");
    expect(placeIn("Demo Warehouse")).toBeNull();
  });

  it("matches Latin names as whole words and airport codes only in capitals", () => {
    expect(placeIn("Departed facility NEW YORK JFK")?.key).toBe("newyork");
    expect(placeIn("Processing at LAX gateway")?.key).toBe("losangeles");
    expect(placeIn("flexible packaging")).toBeNull(); // "lax" inside a word, lower case
    expect(placeIn("Newark, NJ")?.key).toBe("newjersey");
    expect(placeIn("Portlandia Demo")).toBeNull();
  });

  it("does not take the next stop as where the parcel is", () => {
    expect(eventPlace("已从东京发往上海")?.key).toBe("tokyo");
    expect(eventPlace("已发往中国")).toBeNull();
    expect(eventPlace("Departed to Shanghai")).toBeNull();
    expect(eventPlace("包裹处理中", "Facility: Osaka hub")?.key).toBe("osaka");
  });
});

describe("标签", () => {
  it("tries above, below, right, left and drops a label that fits nowhere", () => {
    const req = (key: string, x: number) => ({ key, x, y: 100, w: 40, h: 10, gap: 5 });
    const pos = layoutLabels([req("a", 100), req("b", 100), req("c", 100), req("d", 100), req("e", 100)], []);
    expect(pos.get("a")).toEqual({ cx: 100, cy: 90 });
    expect(pos.get("b")).toEqual({ cx: 100, cy: 110 });
    expect(pos.get("c")).toEqual({ cx: 125, cy: 100 });
    expect(pos.get("d")).toEqual({ cx: 75, cy: 100 });
    expect(pos.has("e")).toBe(false);
    // obstacles (markers) count too
    expect(layoutLabels([req("x", 100)], [{ x: 80, y: 80, w: 40, h: 15 }]).get("x")).toEqual({ cx: 100, cy: 110 });
  });
});

describe("投影", () => {
  it("puts the Pacific in the middle", () => {
    const sh = project(31.23, 121.47);
    const ny = project(40.71, -74);
    const ldn = project(51.5, 0);
    expect(ldn.x).toBeLessThan(sh.x);
    expect(sh.x).toBeLessThan(ny.x);
    expect(ny.x).toBeLessThan(MAP_W);
    expect(sh.y).toBeGreaterThan(0);
    expect(sh.y).toBeLessThan(MAP_H);
  });

  it("fits, zooms and arcs", () => {
    expect(fitView([])).toEqual(FULL_VIEW);
    const v = fitView([project(31.23, 121.47), project(29.87, 121.55)]);
    expect(v.w).toBeGreaterThanOrEqual(140);
    expect(Math.abs(v.w / v.h - VIEW_RATIO)).toBeLessThan(0.01);
    const z = zoomView(FULL_VIEW, 0.5);
    expect(z.w).toBe(MAP_W / 2);
    expect(zoomView(FULL_VIEW, 3).w).toBe(MAP_W);
    expect(FULL_VIEW.h).toBeGreaterThan(MAP_H); // sea above and below
    expect(arcPath({ x: 0, y: 100 }, { x: 100, y: 100 })).toMatch(/^M0 100 Q50\.0 78\.0 100 100$/);
  });
});

const pkg = (p: Partial<MapPackage> & { packageId: string }): MapPackage => ({
  orderId: null,
  trackingNo: `DEMO${p.packageId}0001`,
  carrier: "Acme Express",
  stage: "in_transit",
  phase: "intl",
  forwarded: true,
  originName: "Acme 特拉华仓",
  origin: "delaware",
  current: "tokyo",
  destination: null,
  nodes: [
    { place: "delaware", label: "特拉华", firstAt: null, lastAt: null, summary: null },
    { place: "tokyo", label: "东京", firstAt: "2026-12-10T01:00:00Z", lastAt: "2026-12-10T02:00:00Z", summary: "到达东京" },
  ],
  lastEventAt: "2026-12-10T02:00:00Z",
  lastSummary: "到达东京",
  eta: "2026-12-14",
  etaFrom: "2026-12-13",
  etaTo: "2026-12-15",
  ...p,
});

describe("前端拼数据", () => {
  const now = Date.parse("2026-12-11T04:00:00Z"); // 周五
  const view: TransitMapView = {
    ok: true,
    packages: [
      pkg({ packageId: "a", eta: "2026-12-12" }),
      pkg({ packageId: "b", phase: "customs", current: "ningbo", destination: "shanghai", carrier: "Demo Air", eta: "2026-12-20", etaFrom: null, etaTo: null }),
      pkg({ packageId: "c", phase: "inbound", current: null, nodes: [], origin: null, originName: null, lastEventAt: null, eta: null, etaFrom: null, etaTo: null }),
    ],
    recent: [],
    todayEvents: 4,
    usualDestination: "ningbo",
    generatedAt: new Date(now).toISOString(),
  };
  const shipments = [{ id: "s-a", pageId: "p-a", serverPackageId: "a", name: "Demo 耳机", item: "", trackingNo: "DEMOa0001", eventAt: "2026-12-07T00:00:00Z", status: "运输中", packageStage: "in_transit" } as unknown as Shipment];
  const rows = joinRows(view, shipments, "hangzhou", now);

  it("joins names, stale and the destination", () => {
    expect(rows.map((r) => [r.name, r.tail, r.pageId, r.dest])).toEqual([
      ["Demo 耳机", "0001", "p-a", "hangzhou"],
      ["DEMOb0001", "0001", null, "shanghai"],
      ["DEMOc0001", "0001", null, "hangzhou"],
    ]);
    // a: last update 4 days ago per the board; b: per its own events (26 h, not yet)
    expect(rows.map((r) => r.stale)).toEqual([true, false, false]);
  });

  it("阶段和灯照运单卡的；卡片是国际运输、还没到转运仓的，字留「待入仓」，灯是蓝的", () => {
    const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
    const card = (id: string, over: object) =>
      ({ id: `s-${id}`, serverPackageId: id, name: id, trackingNo: `DEMO${id}`, status: "运输中", packageStage: "in_transit", packageLatest: "离开转运中心", eventAt: at(5), ...over }) as unknown as Shipment;
    const joined = (id: string, server: Partial<MapPackage>, over: object, t = now) =>
      joinRows({ ...view, packages: [pkg({ packageId: id, ...server })] }, [card(id, over)], null, t)[0]!;
    const look = (r: ReturnType<typeof joined>) => [r.phase, r.light.color, r.light.text, r.stale];

    expect(look(joined("w", { phase: "intl" }, { packageStage: "at_warehouse", eventAt: at(200) }))).toEqual(["warehouse", "purple", "已入仓", false]);
    expect(look(joined("k", { phase: "domestic" }, { packageLatest: "进口清关处理中" }))).toEqual(["customs", "yellow", "清关中", false]);
    expect(look(joined("d", { phase: "customs" }, { packageLatest: "派送员正在派送" }))).toEqual(["domestic", "blue", "国内派送", false]);
    expect(look(joined("p", { phase: "domestic" }, { packageStage: "awaiting_pickup" }))).toEqual(["pickup", "yellow", "待取件", false]);
    expect(look(joined("i", { phase: "customs" }, {}))).toEqual(["intl", "blue", "国际运输", false]);
    // 服务端认出还没到转运仓
    expect(look(joined("n", { phase: "inbound" }, {}))).toEqual(["inbound", "blue", "待入仓", false]);
    expect(look(joined("n", { phase: "inbound" }, { eventAt: at(60) }))).toEqual(["inbound", "red", "待入仓 · 停更 60 小时", true]);
    // 停更跟着时间走：数据没变，过了 48 小时就红
    expect(joined("t", {}, { eventAt: at(47) }).stale).toBe(false);
    expect(joined("t", {}, { eventAt: at(47) }, now + 3_600_000).light.text).toBe("国际运输 · 停更 48 小时");
    // 没有运单卡的，阶段照服务端的
    const bare = joinRows({ ...view, packages: [pkg({ packageId: "x", phase: "warehouse", stage: "at_warehouse" })] }, [], null, now)[0]!;
    expect([bare.phase, bare.light.color, bare.stale]).toEqual(["warehouse", "purple", false]);
  });

  it("counts, filters and groups", () => {
    expect(mapMetrics(rows, view, now)).toEqual({ inTransit: 3, todayEvents: 4, stale: 1, thisWeek: 1 });
    expect(weekEnd(now)).toBe("2026-12-13");
    expect(phaseDistribution(rows).map((d) => [d.key, d.n, d.pct])).toEqual([
      ["inbound", 1, 33.3],
      ["intl", 1, 33.3],
      ["customs", 1, 33.4],
    ]);
    expect(filterRows(rows, { phase: "all", carrier: "Demo Air", origin: "" }).map((r) => r.packageId)).toEqual(["b"]);
    expect(filterRows(rows, { phase: "intl", carrier: "", origin: "Acme 特拉华仓" }).map((r) => r.packageId)).toEqual(["a"]);
    expect(groupByPlace(rows, "origin").map((g) => [g.key, g.rows.length])).toEqual([["delaware", 2]]);
    expect(groupByPlace(rows, "dest").map((g) => g.key).sort()).toEqual(["hangzhou", "shanghai"]);
    expect(unknownRows(rows).map((r) => r.packageId)).toEqual(["c"]);
  });

  it("numbers the stops of one parcel and adds the destination", () => {
    const s = routeStops(rows[0]!);
    expect(s.map((x) => [x.n, x.place.key, x.state])).toEqual([
      [1, "delaware", "done"],
      [2, "tokyo", "current"],
      [3, "hangzhou", "todo"],
    ]);
    expect(etaText(rows[0]!, Date.parse("2026-12-10T04:00:00Z"))).toBe("预计送达 12/13–12/15");
    expect(etaText(rows[1]!, Date.parse("2026-12-10T04:00:00Z"))).toBe("预计送达 12/20");
    expect(etaText(rows[2]!, Date.parse("2026-12-10T04:00:00Z"))).toBe("预计送达待定");
  });
});
