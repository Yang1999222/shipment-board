/** R1.10 包裹状态灯：阶段 × 轨迹 → 灯（v3 文档 §2.2.1 的表）。 */
import { describe, expect, it } from "vitest";
import { combineLights, inCustoms, packageLight, packagePhase, staleHours, type LightPackage } from "../shared/domain/packageLight.ts";
import { homeColumnForShipment } from "../src/lib/homePipeline.ts";
import { shipmentLight } from "../src/lib/shipmentLight.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";
import type { Shipment } from "../src/types.ts";

const NOW = Date.parse("2026-12-25T04:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const pkg = (over: Partial<LightPackage>): LightPackage => ({ stage: "in_transit", trackingNo: "DEMO-JP-0001", latest: "离开转运中心", lastEventAt: ago(5), ...over });
const color = (over: Partial<LightPackage>) => packageLight(pkg(over), NOW).color;

describe("阶段 × 单号 × 轨迹", () => {
  const cases: [string, Partial<LightPackage>, [string, string, string, string]][] = [
    ["待发货", { stage: "pending_ship", latest: "卖家已打印面单" }, ["gray", "gray", "gray", "red"]],
    ["运输中", {}, ["none", "none", "blue", "red"]],
    ["清关中", { latest: "进口清关处理中" }, ["none", "none", "yellow", "red"]],
    ["待取件", { stage: "awaiting_pickup" }, ["yellow", "yellow", "yellow", "red"]],
    ["已入仓", { stage: "at_warehouse" }, ["purple", "purple", "purple", "purple"]],
    ["已签收", { stage: "delivered" }, ["green", "green", "green", "green"]],
    ["已取消", { stage: "cancelled" }, ["none", "none", "none", "none"]],
  ];
  it.each(cases)("%s", (_, over, [noNumber, noEvent, fresh, old]) => {
    expect(color({ ...over, trackingNo: "", lastEventAt: null })).toBe(noNumber);
    expect(color({ ...over, lastEventAt: null })).toBe(noEvent);
    expect(color({ ...over, lastEventAt: ago(47) })).toBe(fresh);
    expect(color({ ...over, lastEventAt: ago(48) })).toBe(old);
  });

  it("字：96 小时以内写小时，再久写天；空心的说为什么", () => {
    expect(packageLight(pkg({ latest: "清关中", lastEventAt: ago(72) }), NOW).text).toBe("清关中 · 停更 72 小时");
    expect(packageLight(pkg({ lastEventAt: ago(95) }), NOW).text).toBe("国际运输 · 停更 95 小时");
    expect(packageLight(pkg({ lastEventAt: ago(121) }), NOW).text).toBe("国际运输 · 停更 5 天");
    expect(packageLight(pkg({ trackingNo: " ", lastEventAt: null }), NOW).title).toBe("国际运输，还没填单号");
    expect(packageLight(pkg({ lastEventAt: null }), NOW).title).toBe("国际运输，还没查到物流");
  });
});

describe("停更从哪一刻算", () => {
  it("换了新单号重新算 48 小时", () => {
    expect(staleHours(pkg({ lastEventAt: ago(120), trackingSince: ago(1) }), NOW)).toBeNull();
    expect(staleHours(pkg({ lastEventAt: ago(120), trackingSince: ago(50) }), NOW)).toBe(50);
    expect(staleHours(pkg({ lastEventAt: ago(60), trackingSince: ago(120) }), NOW)).toBe(60);
  });

  it("新单号还没查到轨迹：48 小时内空心，超过了才红", () => {
    expect(packageLight(pkg({ lastEventAt: ago(120), trackingSince: ago(1) }), NOW)).toMatchObject({ color: "none", title: "国际运输，新单号还没查到物流" });
    expect(color({ lastEventAt: ago(120), trackingSince: ago(50) })).toBe("red");
    expect(color({ lastEventAt: ago(2), trackingSince: ago(50) })).toBe("blue");
    // 从来没有过轨迹的也一样
    expect(color({ lastEventAt: null, trackingSince: ago(1) })).toBe("none");
    expect(color({ lastEventAt: null, trackingSince: ago(50) })).toBe("red");
    expect(color({ lastEventAt: null })).toBe("none");
  });

  it("时间写在将来的轨迹不算", () => {
    expect(staleHours(pkg({ lastEventAt: ago(-9) }), NOW)).toBeNull();
    expect(color({ lastEventAt: ago(-0.5) })).toBe("blue");
  });
});

describe("认清关", () => {
  it.each([
    "进口清关处理中", "已到达目的口岸", "海关查验", "等待放行", "清关未放行", "离开始发口岸，已提交清关",
    "Held by customs", "Customs clearance in progress", "Package not yet released by customs",
    "Sendung befindet sich in der Zollabfertigung", "通関手続き中", "税関検査のため保留", "出口清关完成，进口清关中",
  ])("算：%s", (t) => expect(inCustoms(t)).toBe(true));

  it.each([
    "清关完成", "已清关，交付国内快递", "海关已放行", "离开始发口岸", "安检放行，等待装机", "Released by customs", "Cleared customs",
    "Customs clearance completed", "Verzollung abgeschlossen", "Sendung verzollt", "通関手続きが完了しました", "輸入許可", "Handed over to export customs", "出口清关中", "出口海关放行", "离开转运中心", "", null,
  ])("不算：%s", (t) => expect(inCustoms(t)).toBe(false));

  it("已入仓、待取件的先判，不会因为轨迹里有「清关」变成清关中", () => {
    expect(packagePhase({ stage: "at_warehouse", latest: "清关资料已收到" })).toBe("at_warehouse");
    expect(packagePhase({ stage: "awaiting_pickup", latest: "海关已交件" })).toBe("awaiting_pickup");
  });
});

describe("一行里有几个包裹", () => {
  const light = (over: Partial<LightPackage>) => packageLight(pkg(over), NOW);
  const done = light({ stage: "delivered" });
  const moving = light({});
  const stale = light({ lastEventAt: ago(72) });
  const inside = light({ stage: "at_warehouse" });
  const blank = light({ trackingNo: "", lastEventAt: null });

  it("按最急的亮，写明几个里的几个", () => {
    expect(combineLights([done, moving])).toMatchObject({ color: "blue", text: "国际运输 · 1/2 已签收" });
    expect(combineLights([moving, stale, done])).toMatchObject({ color: "red", text: "国际运输 · 停更 72 小时 · 1/3 已签收" });
    expect(combineLights([inside, moving])).toMatchObject({ color: "blue", text: "国际运输 · 1/2 已入仓" });
    expect(combineLights([moving, moving]).text).toBe("国际运输");
  });

  it("没到齐的不亮绿，还有没到仓的不亮紫", () => {
    expect(combineLights([done, blank]).color).toBe("none");
    expect(combineLights([done, inside]).color).toBe("purple");
    expect(combineLights([inside, blank]).color).toBe("none");
    expect(combineLights([done, done]).color).toBe("green");
  });

  it("已取消的不参加；都取消了才写已取消；停更的取最久的", () => {
    const gone = light({ stage: "cancelled" });
    expect(combineLights([gone, done])).toMatchObject({ color: "green", text: "已签收" });
    expect(combineLights([gone, gone]).label).toBe("已取消");
    expect(combineLights([stale, light({ lastEventAt: ago(90) })]).staleHours).toBe(90);
    expect(combineLights([]).color).toBe("gray");
  });
});

describe("运单卡", () => {
  const ship = (over: Partial<Shipment>): Shipment =>
    ({ id: "x", pageId: "x", item: "Demo", status: "运输中", latest: "", trackingNo: "DEMO-1", eventAt: ago(3), packageStage: "in_transit", ...over }) as Shipment;

  it("只看包裹自己最新那条轨迹，不看商品名和订单的最新动态", () => {
    expect(homeColumnForShipment(ship({ item: "海关锁行李箱", latest: "离开转运中心" }))).toBe("intl_transit");
    expect(homeColumnForShipment(ship({ latest: "进口清关处理中", packageLatest: "" }))).toBe("intl_transit");
    expect(homeColumnForShipment(ship({ packageLatest: "Held by customs" }))).toBe("customs");
  });

  it("部分签收的单里还在路上的那个包裹照自己的阶段亮", () => {
    expect(shipmentLight(ship({ status: "部分签收" as Shipment["status"], packageLatest: "派送中" }), NOW)).toMatchObject({ color: "blue", label: "国内派送" });
    expect(shipmentLight(ship({ status: "部分签收" as Shipment["status"], packageStage: "delivered" }), NOW).color).toBe("green");
  });

  it("还没有包裹的单：灰灯、待入仓，不照整张订单的动态认", () => {
    const order = { id: "o1", platform: "Amazon.co.jp", orderNo: "DEMO-1", status: "待发货", latestSummary: "进口清关处理中", items: [], packages: [] } as unknown as ApiOrder;
    const [s] = apiOrderToShipments(order);
    expect(homeColumnForShipment(s!)).toBe("awaiting_inbound");
    expect(shipmentLight(s!, NOW)).toMatchObject({ color: "gray", text: "待入仓", title: "还没有包裹" });
    const [gone] = apiOrderToShipments({ ...order, status: "已取消" });
    expect(shipmentLight(gone!, NOW).label).toBe("已取消");
  });

  it("待取件归在国内派送那一列，灯是黄的", () => {
    const s = ship({ status: "待取件", packageStage: "awaiting_pickup" });
    expect(homeColumnForShipment(s)).toBe("domestic");
    expect(shipmentLight(s, NOW)).toMatchObject({ color: "yellow", text: "待取件" });
  });
});
